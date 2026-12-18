// Demo mode: builds /api/situation in the browser from the same MockData files the ASP.NET server reads.
// This mirrors SituationController and RosterStore so the hosted demo needs no server.
import type { Facility, People, Posture, Audience, Situation, Thresholds, DecisionWindow } from '../api';
import facilityJson from '../../../bbna-hackmw26.Server/MockData/facility.json';
import employeesJson from '../../../bbna-hackmw26.Server/MockData/employees.json';
import thresholdsJson from '../../../bbna-hackmw26.Server/MockData/thresholds.json';
import templatesJson from '../../../bbna-hackmw26.Server/MockData/message-templates.json';

interface ScenarioFile {
    id: string;
    label: string;
    recommendation: Situation['recommendation'];
    weather: Omit<Situation['weather'], 'observedAt' | 'forecastIssuedAt' | 'roadsReportedAt'>;
}

const scenarioFiles = import.meta.glob<ScenarioFile>('../../../bbna-hackmw26.Server/MockData/scenarios/*.json', {
    eager: true,
    import: 'default',
});

export const SCENARIOS: Record<string, ScenarioFile> = Object.fromEntries(
    Object.values(scenarioFiles).map(s => [s.id, s]),
);

export const DEFAULT_SCENARIO = 'winter-storm';

// ----- Roster (port of RosterStore.Summarize) -----

interface Employee {
    id: string;
    name: string;
    role: string;
    assignment: 'Essential' | 'TeleworkReady' | 'OnSite';
    status: 'Active' | 'Leave' | 'Travel';
    accommodation: 'TextFirst' | 'Relay' | null;
}

const employees = (employeesJson as { employees: Employee[] }).employees;

function population() {
    return {
        employees: employees.length,
        essentialPersonnel: employees.filter(e => e.assignment === 'Essential').length,
        teleworkEligible: employees.filter(e => e.assignment === 'TeleworkReady').length,
    };
}

function logic(e: Employee) {
    if (e.status === 'Leave') return 'Approved leave';
    if (e.status === 'Travel') return 'On official travel';
    if (e.assignment === 'Essential') return 'Essential personnel';
    if (e.assignment === 'TeleworkReady') return 'Telework-ready';
    return 'On-site only';
}

function routing(e: Employee): string[] {
    if (e.status !== 'Active') return [];
    if (e.accommodation === 'TextFirst') return ['SMS', 'Email'];
    if (e.accommodation === 'Relay') return ['SMS', 'Relay', 'Email'];
    return e.assignment === 'Essential' ? ['SMS', 'Voice', 'Email'] : ['SMS', 'Email'];
}

function summarize(): People {
    const included = employees.filter(e => e.status === 'Active');
    const onLeave = employees.filter(e => e.status === 'Leave').length;
    const onTravel = employees.filter(e => e.status === 'Travel').length;

    const steps: People['staff']['steps'] = [{ label: `${employees.length} employees assigned to office`, detail: 'Agency HR roster' }];
    if (onLeave > 0) steps.push({ label: `${onLeave} on approved leave`, detail: 'No commute impact' });
    if (onTravel > 0) steps.push({ label: `${onTravel} on official travel`, detail: 'Different duty location' });
    steps.push({ label: `${included.length} final recipients`, detail: 'Each gets the message for their assignment', final: true });

    const essential = included.filter(e => e.assignment === 'Essential').length;
    const audiences: Record<Audience, number> = {
        teleworkReady: included.filter(e => e.assignment === 'TeleworkReady').length,
        onsite: included.filter(e => e.assignment === 'OnSite').length,
        essential,
    };

    const sample = [
        ...included.filter(e => e.assignment === 'Essential').slice(0, 2),
        ...included.filter(e => e.assignment === 'TeleworkReady').slice(0, 1),
        ...included.filter(e => e.assignment === 'OnSite').slice(0, 1),
        ...employees.filter(e => e.status === 'Leave').slice(0, 1),
        ...employees.filter(e => e.status === 'Travel').slice(0, 1),
    ].map(e => ({ name: e.name, role: e.role, logic: logic(e), routing: routing(e), included: e.status === 'Active' }));

    const textFirst = included.filter(e => e.accommodation === 'TextFirst').length;
    const relay = included.filter(e => e.accommodation === 'Relay').length;
    const count = (n: number) => (n === 1 ? '1 employee' : `${n} employees`);
    const receive = (n: number) => (n === 1 ? 'receives' : 'receive');
    const parts: string[] = [];
    if (textFirst > 0) parts.push(`${count(textFirst)} ${receive(textFirst)} text-first messages and Section 508–compliant email.`);
    if (relay > 0) parts.push(`${count(relay)} ${receive(relay)} voice messages through a relay service.`);

    return {
        dataNote: 'Fictional people for a demo, read from the employees table.',
        resolvedAgainst: "Roster resolved against today's leave and travel records.",
        staff: {
            assigned: employees.length,
            recipients: included.length,
            excluded: employees.length - included.length,
            essential,
            steps,
        },
        audiences,
        accessibility: {
            title: 'Accessibility routing',
            detail: parts.length ? parts.join(' ') : "No one on today's roster needs alternate routing.",
        },
        sample,
    };
}

// ----- Time zone helpers -----

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

interface LocalParts { year: number; month: number; day: number; hour: number; minute: number; second: number }

function localParts(instant: Date, zone: string): LocalParts {
    const parts = new Intl.DateTimeFormat('en-US', {
        timeZone: zone, hourCycle: 'h23',
        year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
    }).formatToParts(instant);
    const get = (type: string) => Number(parts.find(p => p.type === type)?.value);
    return { year: get('year'), month: get('month'), day: get('day'), hour: get('hour'), minute: get('minute'), second: get('second') };
}

// Minutes the zone is ahead of UTC at an instant (negative for the Americas).
function offsetMinutes(instant: Date, zone: string): number {
    const p = localParts(instant, zone);
    const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
    return Math.round((asUtc - Math.floor(instant.getTime() / 1000) * 1000) / 60000);
}

const pad = (n: number, width = 2) => String(Math.abs(n)).padStart(width, '0');

// ISO 8601 with the zone's offset, like DateTimeOffset.ToString("o") on the server.
export function zonedIso(instant: Date, zone: string): string {
    const p = localParts(instant, zone);
    const offset = offsetMinutes(instant, zone);
    const sign = offset < 0 ? '-' : '+';
    return `${p.year}-${pad(p.month)}-${pad(p.day)}T${pad(p.hour)}:${pad(p.minute)}:${pad(p.second)}`
        + `.${pad(instant.getMilliseconds(), 3)}${sign}${pad(Math.trunc(offset / 60))}:${pad(offset % 60)}`;
}

// The instant a wall-clock time on a calendar day happens in the zone.
function instantAt(year: number, month: number, day: number, hour: number, minute: number, zone: string): Date {
    const guess = Date.UTC(year, month - 1, day, hour, minute);
    let instant = new Date(guess - offsetMinutes(new Date(guess), zone) * 60000);
    instant = new Date(guess - offsetMinutes(instant, zone) * 60000);
    return instant;
}

// ----- Decision window (port of SituationController.BuildDecisionWindow) -----

interface FacilityFile extends Omit<Facility, 'population'> {
    recordPrefix: string;
    decisionSchedule: { kind: DecisionWindow['steps'][number]['kind']; time: string; title: string; detail: string }[];
}

function buildDecisionWindow(facility: FacilityFile, now: Date): DecisionWindow {
    const zone = facility.timeZone;
    const local = localParts(now, zone);
    const [openH, openM] = facility.hours.opens.split(':').map(Number);
    const today = new Date(Date.UTC(local.year, local.month - 1, local.day));
    const beforeOpening = local.hour * 60 + local.minute < openH * 60 + openM;

    const day = new Date(today);
    if (!beforeOpening) day.setUTCDate(day.getUTCDate() + 1);
    while (!facility.hours.days.includes(WEEKDAYS[day.getUTCDay()])) day.setUTCDate(day.getUTCDate() + 1);

    const y = day.getUTCFullYear(), m = day.getUTCMonth() + 1, d = day.getUTCDate();
    let decisionDue: Date | undefined;
    const steps = facility.decisionSchedule.map(step => {
        const [h, min] = step.time.split(':').map(Number);
        const at = instantAt(y, m, d, h, min, zone);
        if (step.kind === 'decision') decisionDue = at;
        return { ...step, at: zonedIso(at, zone) };
    });
    const due = decisionDue ?? instantAt(y, m, d, 5, 0, zone);
    const dueLocal = localParts(due, zone);

    const dayDiff = Math.round((day.getTime() - today.getTime()) / 86400000);
    const dayLabel = dayDiff === 0 ? 'Today' : dayDiff === 1 ? 'Tomorrow' : WEEKDAYS[day.getUTCDay()];
    const monthName = day.toLocaleString('en-US', { month: 'long', timeZone: 'UTC' });

    return {
        recordId: `${facility.recordPrefix}-${y}-${pad(m)}${pad(d)}-${pad(dueLocal.hour)}${pad(dueLocal.minute)}`,
        operatingDate: `${y}-${pad(m)}-${pad(d)}`,
        operatingDayLabel: `${WEEKDAYS[day.getUTCDay()]}, ${monthName} ${d}`,
        dayLabel,
        decisionDueAt: zonedIso(due, zone),
        steps,
    };
}

// ----- /api/situation -----

export function buildSituation(scenarioId?: string | null): Situation | undefined {
    const chosen = SCENARIOS[scenarioId || DEFAULT_SCENARIO];
    if (!chosen) return undefined;

    const file = facilityJson as unknown as FacilityFile;
    const facility = { ...file, population: population() } as Facility & FacilityFile;
    const now = new Date();
    const zone = facility.timeZone;
    const minutesAgo = (n: number) => zonedIso(new Date(now.getTime() - n * 60000), zone);

    return {
        isMock: true,
        scenario: chosen.id,
        scenarios: Object.values(SCENARIOS)
            .map(s => ({ id: s.id, label: s.label }))
            .sort((a, b) => (a.label < b.label ? -1 : a.label > b.label ? 1 : 0)),
        generatedAt: zonedIso(now, zone),
        decisionWindow: buildDecisionWindow(file, now),
        facility,
        recommendation: structuredClone(chosen.recommendation),
        weather: {
            ...structuredClone(chosen.weather),
            observedAt: minutesAgo(7),
            forecastIssuedAt: minutesAgo(52),
            roadsReportedAt: minutesAgo(21),
        },
        people: summarize(),
        thresholds: thresholdsJson as Thresholds,
        messageTemplates: templatesJson as Record<Posture, Record<Audience, string>>,
    };
}
