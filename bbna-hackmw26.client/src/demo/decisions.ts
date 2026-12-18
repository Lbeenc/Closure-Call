// Demo mode: the decision log (/api/decisions) kept in the visitor's browser instead of SQLite.
// Same shape and the same SHA-256 hash chain as DecisionLogStore, so the integrity check is real.
import type { AuditEvent, DecisionRecord, DecisionRecordDetail, Posture } from '../api';
import { POSTURES } from '../format';

const STORAGE_KEY = 'closure-call-demo-log';
const FACILITY_CODE = 'KC';
const FACILITY_NAME = 'USDA Economic Research Service - Kansas City Facility';
const CURRENT_USER = 'Current user';

interface StoredEvent extends AuditEvent { recordId: string; rawPayload: string | null }
interface Store { records: DecisionRecord[]; events: StoredEvent[] }

function load(): Store {
    try {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (raw) return JSON.parse(raw) as Store;
    } catch { /* fall through to an empty log */ }
    return { records: [], events: [] };
}

function save(store: Store) {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(store)); } catch { /* storage full or blocked */ }
}

async function sha256(text: string): Promise<string> {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
    return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
}

const computeHash = (prev: string | null, recordId: string, at: string, kind: string, actor: string,
    title: string, detail: string, payload: string | null) =>
    sha256(JSON.stringify([prev, recordId, at, kind, actor, title, detail, payload]));

async function append(store: Store, recordId: string, at: string, kind: AuditEvent['kind'], actor: string,
    title: string, detail: string, payload: unknown) {
    const prev = store.events.filter(e => e.recordId === recordId).at(-1)?.hash ?? null;
    const rawPayload = payload === undefined || payload === null ? null : JSON.stringify(payload);
    const hash = await computeHash(prev, recordId, at, kind, actor, title, detail, rawPayload);
    const seq = (store.events.at(-1)?.seq ?? 0) + 1;
    store.events.push({ seq, occurredAt: at, kind, actor, title, detail, payload: payload ?? null, prevHash: prev, hash, recordId, rawPayload });
}

async function detail(store: Store, record: DecisionRecord): Promise<DecisionRecordDetail> {
    const events = store.events.filter(e => e.recordId === record.id);
    let expectedPrev: string | null = null;
    let brokenAtSeq: number | null = null;
    for (const e of events) {
        const hash = await computeHash(e.prevHash, e.recordId, e.occurredAt, e.kind, e.actor, e.title, e.detail, e.rawPayload);
        if (e.prevHash !== expectedPrev || e.hash !== hash) { brokenAtSeq = e.seq; break; }
        expectedPrev = e.hash;
    }
    return {
        record,
        events: events.map(e => ({
            seq: e.seq, occurredAt: e.occurredAt, kind: e.kind, actor: e.actor, title: e.title,
            detail: e.detail, payload: e.payload, prevHash: e.prevHash, hash: e.hash,
        })),
        integrity: { valid: brokenAtSeq === null, eventCount: events.length, brokenAtSeq },
    };
}

export async function listDecisions(): Promise<DecisionRecordDetail[]> {
    const store = load();
    const records = [...store.records].sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : b.id.localeCompare(a.id)));
    return Promise.all(records.map(r => detail(store, r)));
}

interface LogRequest {
    recordId?: string | null;
    recommendedPosture?: Posture;
    reason?: string;
    rulesetVersion?: string;
    evidence?: { summary?: string; sources?: unknown };
    finalPosture?: Posture;
    rationale?: string | null;
}

export async function postDecision(body: LogRequest): Promise<{ status: number; body: unknown }> {
    const store = load();
    const now = new Date().toISOString();
    const problem = (status: number, title: string) => ({ status, body: { title, status } });

    if (!body.recordId) {
        const { recommendedPosture, reason, rulesetVersion, evidence } = body;
        if (!recommendedPosture || !reason || !rulesetVersion || !evidence?.summary) {
            return problem(400, 'recommendedPosture, reason, rulesetVersion, and evidence.summary are required to open a record.');
        }
        const d = new Date();
        const prefix = `${FACILITY_CODE}-${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}${String(d.getUTCDate()).padStart(2, '0')}-`;
        const id = `${prefix}${String(store.records.filter(r => r.id.startsWith(prefix)).length + 1).padStart(4, '0')}`;
        const record: DecisionRecord = {
            id, facilityCode: FACILITY_CODE, facilityName: FACILITY_NAME, status: 'AwaitingDecision',
            recommendedPosture, recommendationReason: reason, rulesetVersion,
            finalPosture: null, action: null, decidedBy: null, decidedAt: null, createdAt: now,
        };
        store.records.push(record);
        await append(store, id, now, 'EvidenceCaptured', 'system', 'Automated evidence capture completed', evidence.summary, evidence.sources);
        await append(store, id, now, 'RecommendationGenerated', 'rules-engine', 'Rules engine generated recommendation',
            `Recommended ${POSTURES[recommendedPosture].label.toLowerCase()} under ruleset ${rulesetVersion}. ${reason}`,
            { recommendedPosture, rulesetVersion });
        save(store);
        return { status: 201, body: await detail(store, record) };
    }

    const record = store.records.find(r => r.id === body.recordId);
    if (!body.finalPosture) return problem(400, 'finalPosture is required to record a decision.');
    if (!record) return problem(404, `No decision record '${body.recordId}'.`);
    if (body.finalPosture !== record.recommendedPosture && !body.rationale?.trim()) {
        return problem(400, 'A rationale is required when overriding the recommendation.');
    }
    if (record.status !== 'AwaitingDecision') return problem(409, 'This record has already been decided.');

    const action = body.finalPosture === record.recommendedPosture ? 'Accepted' : 'Overridden';
    let text = action === 'Accepted'
        ? `${CURRENT_USER} accepted the recommendation: ${POSTURES[body.finalPosture].label.toLowerCase()}.`
        : `${CURRENT_USER} overrode the recommendation (${POSTURES[record.recommendedPosture].label} → ${POSTURES[body.finalPosture].label}).`;
    if (body.rationale?.trim()) text += ` Rationale: ${body.rationale}`;

    Object.assign(record, { status: 'Decided', finalPosture: body.finalPosture, action, decidedBy: CURRENT_USER, decidedAt: now });
    await append(store, record.id, now, 'DecisionRecorded', CURRENT_USER, 'Human decision recorded', text, {
        finalPosture: body.finalPosture, action, rationale: body.rationale ?? null,
        client: { ipAddress: null, userAgent: navigator.userAgent },
    });
    save(store);
    return { status: 200, body: await detail(store, record) };
}
