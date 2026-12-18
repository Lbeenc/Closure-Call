// Demo mode for the hosted, static build (VITE_DEMO_MODE=true): answers the app's /api calls in the
// browser, so the site runs without the ASP.NET server, the Node agent server, or AWS credentials.
import { answerQuestion, buildAnalysis } from './agents';
import { listDecisions, postDecision } from './decisions';
import { buildSituation, DEFAULT_SCENARIO } from './situation';

export const DEMO_MODE = import.meta.env.VITE_DEMO_MODE === 'true';
export { DEFAULT_SCENARIO };

const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

// A short pause, so the loading states the real app shows are visible for a moment.
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

async function route(url: URL, init?: RequestInit): Promise<Response | undefined> {
    const method = (init?.method ?? 'GET').toUpperCase();
    const body = () => JSON.parse(String(init?.body ?? '{}'));

    switch (url.pathname) {
        case '/api/situation': {
            const situation = buildSituation(url.searchParams.get('scenario'));
            return situation ? json(situation) : json({ error: 'Unknown scenario.' }, 404);
        }
        case '/api/situation/notify': {
            const request = body();
            return json({ status: 'simulated', ...request, sentAt: new Date().toISOString() });
        }
        case '/api/analyze': {
            const situation = buildSituation(url.searchParams.get('scenario') ?? DEFAULT_SCENARIO);
            if (!situation) return json({ success: false, error: 'Unknown scenario.' }, 404);
            await pause(1200);
            return json({ success: true, data: buildAnalysis(situation, url.searchParams.get('data')) });
        }
        case '/api/chat': {
            const request = body();
            const situation = buildSituation(request.scenario ?? DEFAULT_SCENARIO);
            if (!situation) return json({ success: false, error: 'Unknown scenario.' }, 404);
            await pause(800);
            return json({ success: true, data: answerQuestion(situation, String(request.question ?? '')) });
        }
        case '/api/decisions': {
            if (method === 'GET') return json(await listDecisions());
            const result = await postDecision(body());
            return json(result.body, result.status);
        }
        default:
            if (url.pathname.startsWith('/api/')) {
                return json({ title: 'Live feeds are not part of the hosted demo.' }, 503);
            }
            return undefined;
    }
}

export function installDemoApi() {
    const realFetch = window.fetch.bind(window);
    window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
        const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        const url = new URL(raw, window.location.origin);
        if (url.origin === window.location.origin) {
            const answer = await route(url, init);
            if (answer) return answer;
        }
        return realFetch(input, init);
    };
}
