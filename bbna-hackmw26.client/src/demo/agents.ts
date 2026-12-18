// Demo mode: stands in for the Strands agent team (/api/analyze and /api/chat), which needs Amazon Bedrock.
// The answers are written from each scenario's own data (its weather, its rule checks, and the roster),
// so they say the same things the live team is held to, but no model is called.
import type { Situation, Posture, TeamBrief } from '../api';
import { POSTURES } from '../format';

const ROLES: Record<TeamBrief['id'], string> = {
    meteorologist: 'Meteorologist',
    workforce: 'Workforce analyst',
    rules: 'Rules analyst',
    lead: 'Decision lead',
};

const list = (items: string[]) =>
    items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;

function meteorologist(s: Situation): string {
    const { current, alerts, totals, forecast, roads } = s.weather;
    const alertText = alerts.length
        ? `Active NWS alerts: ${alerts.map(a => `${a.event} (${a.severity.toLowerCase()}, ${a.timing.toLowerCase()})`).join('; ')}.`
        : 'There are no active NWS alerts for Jackson County.';
    const worst = forecast
        .filter(p => p.precipChancePct >= 50 || p.snowIn > 0 || p.iceIn > 0)
        .map(p => `${p.shortForecast.toLowerCase()} during the ${p.period.toLowerCase()} (${p.window})`);
    const amounts = [
        totals.snowIn > 0 ? `${totals.snowIn} in of snow` : '',
        totals.iceIn > 0 ? `${totals.iceIn} in of ice` : '',
        `wind chill as low as ${totals.minWindChillF}°F`,
        `gusts to ${totals.maxGustMph} mph`,
    ].filter(Boolean);
    return [
        `Now: ${current.conditions.toLowerCase()}, ${current.temperatureF}°F${current.windChillF !== null ? ` (feels like ${current.windChillF}°F)` : ''}, ${current.windDirection} wind ${current.windSpeedMph} mph, visibility ${current.visibilityMi} mi.`,
        alertText,
        worst.length ? `The forecast brings ${list(worst)}.` : 'The workday forecast stays quiet.',
        `Workday totals: ${list(amounts)}. Roads: ${roads.status.toLowerCase()}. ${roads.detail}`,
    ].join(' ');
}

function workforce(s: Situation): string {
    const { staff, audiences, accessibility } = s.people;
    const opens = s.facility.hours.label;
    const commute = s.decisionWindow.steps.find(step => step.kind === 'commute');
    return [
        `${staff.recipients} of ${staff.assigned} assigned employees need a message; ${staff.excluded} are on leave or travel.`,
        `${audiences.teleworkReady} are telework-ready, ${audiences.onsite} can only work on site, and ${audiences.essential} are essential personnel who report under any posture short of a shelter order.`,
        `Office hours are ${opens}${commute ? `, and the earliest commutes begin at ${new Date(commute.at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: s.facility.timeZone })}` : ''}. ${accessibility.detail}`,
    ].join(' ');
}

function rules(s: Situation): string {
    const { triggers, thresholdSummary } = s.recommendation;
    const met = triggers.filter(t => t.crossed);
    const notMet = triggers.filter(t => !t.crossed);
    return [
        met.length
            ? `Rules met: ${met.map(t => `${t.rule} (${t.observed} against ${t.threshold})`).join('; ')}.`
            : 'No rule in the decision matrix is met.',
        notMet.length ? `Not met: ${notMet.map(t => `${t.rule} (${t.observed} against ${t.threshold})`).join('; ')}.` : '',
        `${thresholdSummary}, under ruleset ${s.thresholds.rulesetVersion}. No earlier decision in the log points the other way.`,
    ].filter(Boolean).join(' ');
}

function lead(s: Situation): string {
    const r = s.recommendation;
    return `Recommend ${POSTURES[r.posture].label.toLowerCase()} at ${r.confidence}% confidence. ${r.thresholdSummary}. `
        + r.alternatives.map(a => `${POSTURES[a.posture].label}: ${a.note}`).join(' ');
}

export function buildAnalysis(s: Situation, managerNote?: string | null) {
    const r = s.recommendation;
    const audience = s.people.audiences.teleworkReady >= s.people.audiences.onsite ? 'teleworkReady' : 'onsite';
    const email = s.messageTemplates[r.posture][audience].replaceAll('{day}', s.decisionWindow.operatingDayLabel);
    const noteText = managerNote
        ? ` Manager note considered: "${managerNote}". In this demo the agents are not re-run, so the posture is unchanged; the note is kept in the decision record.`
        : '';
    const team: TeamBrief[] = [
        { id: 'meteorologist', role: ROLES.meteorologist, brief: meteorologist(s), toolsUsed: ['get_current_observation', 'get_active_alerts', 'get_decision_day_forecast'] },
        { id: 'workforce', role: ROLES.workforce, brief: workforce(s), toolsUsed: ['get_facility_schedule', 'get_staffing'] },
        { id: 'rules', role: ROLES.rules, brief: rules(s), toolsUsed: ['get_rule_checks', 'get_decision_history'] },
        { id: 'lead', role: ROLES.lead, brief: lead(s), toolsUsed: ['get_rule_checks', 'get_facility_schedule', 'get_staffing'] },
    ];
    return {
        PostureStatus: r.posture,
        Summary: `${r.explanation} What would change it: ${r.whatCouldChange}${noteText}`,
        ConfidencePercentage: r.confidence,
        EmailNotification: email,
        Team: team,
    };
}

// A small rule-based stand-in for the conversation agent, answering from the same scenario data.
export function answerQuestion(s: Situation, question: string): { reply: string; consulted: { id: TeamBrief['id']; role: string }[] } {
    const q = question.toLowerCase();
    const r = s.recommendation;
    const consult = (...ids: TeamBrief['id'][]) => ids.map(id => ({ id, role: ROLES[id] }));
    const posturesAsked = (Object.keys(POSTURES) as Posture[]).filter(p =>
        q.includes(POSTURES[p].label.toLowerCase().split(' ')[0]) || (p === 'delay' && /delay|late start|delayed start/.test(q)));

    if (/why not|instead|alternative|other option/.test(q) || posturesAsked.some(p => p !== r.posture)) {
        const picks = r.alternatives.filter(a => posturesAsked.length === 0 || posturesAsked.includes(a.posture));
        const shown = picks.length ? picks : r.alternatives;
        return {
            reply: shown.map(a => `${POSTURES[a.posture].label}: ${a.note}`).join(' ')
                + ` The team still recommends ${POSTURES[r.posture].label.toLowerCase()} because ${r.thresholdSummary.charAt(0).toLowerCase()}${r.thresholdSummary.slice(1)}.`,
            consulted: consult('rules'),
        };
    }
    if (/who|staff|employee|people|come in|essential|report/.test(q)) {
        return { reply: workforce(s), consulted: consult('workforce') };
    }
    if (/change|upgrade|flip|switch|what if|would it take/.test(q)) {
        return { reply: `What would change the recommendation: ${r.whatCouldChange}`, consulted: consult('meteorologist', 'rules') };
    }
    if (/weather|forecast|snow|ice|wind|cold|storm|rain|flood|tornado|alert|road/.test(q)) {
        return { reply: meteorologist(s), consulted: consult('meteorologist') };
    }
    if (/rule|threshold|matrix|policy|opm/.test(q)) {
        return { reply: rules(s), consulted: consult('rules') };
    }
    return {
        reply: `${r.explanation} (This hosted demo answers from the scenario's data instead of calling the live agent team. Try asking about the weather, who is affected, the rules, or what would change the call.)`,
        consulted: consult('meteorologist', 'workforce', 'rules'),
    };
}
