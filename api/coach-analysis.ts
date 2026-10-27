import { createClient } from '@supabase/supabase-js';

interface GeminiCandidate {
    content?: {
        parts?: Array<{ text?: string }>;
    };
}

interface GeminiResponse {
    candidates?: GeminiCandidate[];
}

export interface ApiRequest {
    headers?: Record<string, string | string[] | undefined>;
    body?: unknown;
}

export interface ApiResponse {
    status: (code: number) => ApiResponse;
    json: (body: unknown) => unknown;
}

interface AuthResult {
    userId: string | null;
    email: string | null;
    invalidToken: boolean;
}

const VIP_EMAILS = [
    'holdacompany@gmail.com'
];

const requestCounts = new Map<string, { count: number; resetAt: number }>();
// Map of userId -> dateStr of last audit (e.g. '2026-08-29')
const dailyUserAudits = new Map<string, string>();

function header(req: ApiRequest, name: string): string {
    const value = req.headers?.[name] ?? req.headers?.[name.toLowerCase()];
    return Array.isArray(value) ? value[0] || '' : value || '';
}

function consumeRateLimit(key: string, limit: number): boolean {
    const now = Date.now();
    const current = requestCounts.get(key);
    if (!current || current.resetAt <= now) {
        requestCounts.set(key, { count: 1, resetAt: now + 60000 });
        return true;
    }
    if (current.count >= limit) return false;
    current.count += 1;
    return true;
}

async function authenticate(req: ApiRequest): Promise<AuthResult> {
    try {
        const authorization = header(req, 'authorization');
        if (!authorization) return { userId: null, email: null, invalidToken: false };

        const token = authorization.replace(/^Bearer\s+/i, '').trim();
        if (!token) return { userId: null, email: null, invalidToken: false };

        const supabaseUrl = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
        const supabaseAnonKey = process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY;
        if (!supabaseUrl || !supabaseAnonKey) return { userId: null, email: null, invalidToken: false };

        const client = createClient(supabaseUrl, supabaseAnonKey);
        const { data, error } = await client.auth.getUser(token);
        if (error || !data?.user) {
            return { userId: null, email: null, invalidToken: true };
        }
        return { userId: data.user.id, email: data.user.email || null, invalidToken: false };
    } catch (err) {
        console.warn('[auth] Error checking token:', err);
        return { userId: null, email: null, invalidToken: false };
    }
}

export async function guardRequest(
    req: ApiRequest,
    res: ApiResponse,
    isTranslateMode: boolean = false
): Promise<{ userId: string; email: string | null; isVip: boolean } | null> {
    const auth = await authenticate(req);
    if (auth.invalidToken || !auth.userId) {
        res.status(401).json({
            error: 'Authentication required. Please log in with a registered account to run AI Coaching.',
            type: 'auth_required'
        });
        return null;
    }

    const email = (auth.email || '').toLowerCase().trim();
    const isVip = VIP_EMAILS.map(e => e.toLowerCase().trim()).includes(email);

    // Rate limiting
    const key = 'user:' + auth.userId;
    const limit = isVip ? 100 : 30;
    if (!consumeRateLimit(key, limit)) {
        res.status(429).json({ error: 'Too many analysis requests. Please try again later.' });
        return null;
    }

    // Daily 1-audit limit for non-VIP registered users (only for fresh audits, not translations)
    if (!isVip && !isTranslateMode) {
        const todayStr = new Date().toISOString().split('T')[0];
        const lastAuditDate = dailyUserAudits.get(auth.userId);
        if (lastAuditDate === todayStr) {
            res.status(429).json({
                error: 'Daily coaching audit limit reached (1/1). Next audit will be available tomorrow.',
                type: 'daily_limit'
            });
            return null;
        }
    }

    return { userId: auth.userId, email: auth.email, isVip };
}

export default async function handler(req: ApiRequest & { method?: string }, res: ApiResponse) {
    if (req.method !== 'POST') {
        return res.status(405).json({ error: 'Method Not Allowed' });
    }

    const body = (req.body || {}) as Record<string, any>;
    const isTranslateMode = body.mode === 'translate';

    const authContext = await guardRequest(req, res, isTranslateMode);
    if (authContext === null) return;

    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
        return res.status(500).json({ error: 'API key not configured', type: 'error' });
    }

    const MODELS = [
        'gemini-3.6-flash',
        'gemini-3.5-flash-lite',
    ];

    // Handle Translation of existing Coaching Analysis
    if (isTranslateMode) {
        const { analysis, language = 'en' } = body;
        if (!analysis) {
            return res.status(400).json({ error: 'Missing analysis object to translate' });
        }

        const langName = language === 'cs' ? 'Czech' : language === 'de' ? 'German' : 'English';
        const translatePrompt = `You are an expert translator for the MacroTrack fitness app.
Translate the text fields in the following nutrition coaching analysis JSON into natural, precise ${langName.toUpperCase()}.

TRANSLATION RULES:
1. Preserve all structural numbers, "grade", "score", "type", "severity", and status codes ("PASS", "WARNING", "CRITICAL", "OPTIMAL", "SUBOPTIMAL") EXACTLY as they are.
2. Only translate human-readable texts: "verdict", "macroIntegrity.comment", "nutrientTiming.comment", "metabolicLeaks[].title", "metabolicLeaks[].description", "directives[]".
3. Write high-quality, professional, direct coaching tone in ${langName}.
4. Return ONLY valid JSON matching the exact same schema.

INPUT JSON:
${JSON.stringify(analysis, null, 2)}`;

        const requestBody = JSON.stringify({
            system_instruction: {
                parts: [{ text: "Always return a valid, well-formed JSON object without markdown fences or conversational text." }]
            },
            contents: [{
                parts: [{ text: translatePrompt }]
            }],
            generationConfig: { responseMimeType: 'application/json' },
        });

        for (const model of MODELS) {
            try {
                const resp = await fetch(
                    `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`,
                    {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: requestBody,
                    }
                );

                if (resp.ok) {
                    const data = (await resp.json()) as GeminiResponse;
                    const textPart = data?.candidates?.[0]?.content?.parts?.find((p: any) => p.text);
                    if (textPart?.text) {
                        const parsed = JSON.parse(textPart.text);
                        return res.status(200).json(parsed);
                    }
                }
            } catch (err) {
                console.warn(`[coach-translate] Model ${model} failed:`, err);
            }
        }

        return res.status(500).json({ error: 'Failed to translate coaching analysis' });
    }

    // Standard Telemetry Analysis Mode
    const {
        period = 'today',
        dailyLog = [],
        consumedKcal = 0,
        consumedProtein = 0,
        consumedCarbs = 0,
        consumedFat = 0,
        targetKcal = 2000,
        targetProtein = 150,
        targetCarbs = 0,
        targetFat = 0,
        exerciseDay = false,
        profile = {},
        historicalSummary = '',
        language = 'en',
        weeklySummary = null
    } = body;

    try {
        const dailyLogSummary = (dailyLog || []).map((item: any) => {
            const timeStr = item.timestamp ? new Date(item.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : 'N/A';
            return `- [${timeStr}] ${item.name}: ${item.kcal} kcal, ${item.protein}g protein, ${item.carbs || 0}g carbs, ${item.fat || 0}g fat`;
        }).join('\n') || '(No meals logged in this scope)';

        const langName = language === 'cs' ? 'Czech' : language === 'de' ? 'German' : 'English';
        const isWeekly = period === '7d';
        const isYesterday = period === 'yesterday';

        const weeklyInfo = weeklySummary ? `
7-DAY AGGREGATED TELEMETRY:
- Days Logged: ${weeklySummary.daysCount || 7} days
- Average Daily Calorie Intake: ${weeklySummary.avgKcal} kcal (Target: ${weeklySummary.avgTargetKcal || targetKcal} kcal)
- Average Daily Protein: ${weeklySummary.avgProtein}g (Target: ${weeklySummary.avgTargetProtein || targetProtein}g)
- Average Daily Carbs: ${weeklySummary.avgCarbs || 0}g | Fat: ${weeklySummary.avgFat || 0}g
- Weekly Workout Split: ${weeklySummary.gymDays || 0} Training Days, ${weeklySummary.restDays || 0} Rest Days
- Overall Target Adherence Rate: ${weeklySummary.adherenceRate || 0}% of days within target corridor
${weeklySummary.smartwatchBurn ? `- Smartwatch Weekly Active Energy Burn: ${weeklySummary.smartwatchBurn} kcal` : ''}
- Total Meals Logged Across Week: ${weeklySummary.totalMeals || dailyLog.length}
- Day-by-Day Progression:
${(weeklySummary.dayByDay || []).map((d: any) => typeof d === 'string' ? `- ${d}` : `- ${d.date}: ${d.kcal} kcal, ${d.protein}g protein (${d.isExercise ? 'Training' : 'Rest'}, Target: ${d.targetKcal} kcal)`).join('\n') || historicalSummary || '(No day-by-day telemetry recorded)'}
` : '';

        const dailyInfo = `
DAILY TELEMETRY CONTEXT:
- Daily Calorie Target: ${targetKcal} kcal ${exerciseDay ? '(Active Workout Mode)' : '(Rest & Recovery Mode)'}
- Daily Protein Target: ${targetProtein}g ${targetCarbs ? `| Target Carbs: ${targetCarbs}g | Target Fat: ${targetFat}g` : ''}
- Consumed in this day: ${consumedKcal} kcal | ${consumedProtein}g Protein | ${consumedCarbs}g Carbs | ${consumedFat}g Fat
- Workout Mode: ${exerciseDay ? 'Active Workout / Training Day' : 'Standard / Rest & Recovery Day'}
- Meals Logged (with timestamps):
${dailyLogSummary}
- Historical Context / Previous Days:
${historicalSummary || '(No previous completed days recorded)'}
`;

        const prompt = `You are a world-class, sharp, highly analytical nutrition and metabolic performance coach in the MacroTrack app (inspired by elite systems like MacroFactor and Carbon Diet Coach).
Your task is to perform an objective, data-driven audit of the user's ${isWeekly ? '7-day nutrition trend, energy expenditure, weekly consistency, and metabolic trajectory' : isYesterday ? "yesterday's completed nutrition log, recovery, and macro adherence" : "daily nutrition log, macronutrient balance, nutrient timing, and recovery"}.
Provide direct, constructive, high-impact feedback to optimize performance and body composition.

IMPORTANT: ALL TEXT STRINGS IN YOUR JSON RESPONSE (verdict, comments, title, description, directives) MUST BE IN ${langName.toUpperCase()}.

USER CONTEXT:
- Audit Scope: ${isWeekly ? 'LAST 7 DAYS COMPREHENSIVE TREND AUDIT' : isYesterday ? 'YESTERDAY COMPLETED DAY AUDIT' : 'TODAY REAL-TIME AUDIT'}
- User Profile: Goal=${profile?.goal || 'Maintain / Recomp'}, Weight=${profile?.weight || 'N/A'} kg, Baseline Activity=${profile?.activityLevel || 'Standard'}
${isWeekly ? weeklyInfo : dailyInfo}

AUDIT GUIDELINES:
${isWeekly ? `1. Macro Integrity: Evaluate 7-day caloric balance, surplus/deficit velocity toward user's goal (${profile?.goal || 'Maintain'}), and protein consistency on training vs rest days.
2. Energy Expenditure & Recovery: Assess workout frequency (${weeklySummary?.gymDays || 0} training days) and caloric adequacy relative to activity.
3. Metabolic Leaks & Friction: Identify chronic weekly caloric drift, weekend overconsumption, protein shortfalls on rest days, or erratic eating habits.
4. Tactical Directives: Provide exactly 3 actionable, high-leverage strategic rules for the upcoming 7-day cycle (including concrete caloric target adjustment suggestions of ±100-150 kcal if expenditure vs goal warrants it).` : `1. Macro Integrity: Did the user hit their protein target without excessive calorie/fat overages? Is macro distribution balanced for their specific day mode (${exerciseDay ? 'Training' : 'Rest'})?
2. Nutrient Timing & Recovery: Are protein feedings distributed appropriately across meals (3-4 pulses of 25-40g protein for muscle protein synthesis)? Are carbs timed effectively around activity?
3. Metabolic Leaks & Friction: Identify hidden liquid calories, excess saturated fat, ultra-processed items, or missing pre/post-fuel.
4. Directives: Provide exactly 3 actionable, high-leverage tactical directives for ${isYesterday ? 'today (immediate course corrections and actionable steps based on yesterday)' : 'tomorrow (immediate actionable steps)'}.`}

OUTPUT ONLY STRICT JSON MATCHING THIS SCHEMA:
{
  "type": "success",
  "grade": "A+" | "A" | "B" | "C" | "D" | "F",
  "score": <number 0-100>,
  "verdict": "<Concise, impactful 1-2 sentence overall summary in ${langName}>",
  "macroIntegrity": {
    "status": "PASS" | "WARNING" | "CRITICAL",
    "score": <number 0-100>,
    "comment": "<Analytical breakdown of calorie and macro balance in ${langName}>"
  },
  "nutrientTiming": {
    "status": "OPTIMAL" | "SUBOPTIMAL" | "CRITICAL",
    "comment": "<Evaluation of feeding intervals, timing, and recovery in ${langName}>"
  },
  "metabolicLeaks": [
    {
      "title": "<Short leak title in ${langName}>",
      "description": "<Why this impedes progress and how to fix it in ${langName}>",
      "severity": "high" | "medium" | "low"
    }
  ],
  "directives": [
    "<Directive 1 in ${langName}>",
    "<Directive 2 in ${langName}>",
    "<Directive 3 in ${langName}>"
  ]
}`;

        const requestBody = JSON.stringify({
            system_instruction: {
                parts: [{ text: "Always return a valid, well-formed JSON object without markdown fences or additional conversational text." }]
            },
            contents: [{
                parts: [{ text: prompt }]
            }],
            generationConfig: { responseMimeType: 'application/json' },
        });

        let geminiResponse: Response | null = null;
        let lastError = '';

        for (const model of MODELS) {
            console.log(`[coach-analysis] Trying model: ${model}`);
            try {
                const resp = await fetch(
                    `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`,
                    {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: requestBody,
                    }
                );

                if (resp.ok) {
                    geminiResponse = resp;
                    break;
                }

                lastError = await resp.text();
                console.warn(`[coach-analysis] Model ${model} failed (${resp.status}):`, lastError);
            } catch (err: any) {
                lastError = err.message || String(err);
                console.warn(`[coach-analysis] Model ${model} exception:`, lastError);
            }
        }

        if (!geminiResponse) {
            return res.status(503).json({ error: 'All AI models unavailable', type: 'error' });
        }

        const data = (await geminiResponse.json()) as GeminiResponse;
        const candidate = data.candidates?.[0];
        const textPart = candidate?.content?.parts?.find((p: any) => p.text);
        if (!textPart || !textPart.text) {
            return res.status(500).json({ error: 'No response from AI coach', type: 'error' });
        }

        const resultText = textPart.text;
        const firstBrace = resultText.indexOf('{');
        const lastBrace = resultText.lastIndexOf('}');
        if (firstBrace === -1 || lastBrace === -1 || lastBrace < firstBrace) {
            return res.status(500).json({ error: 'Invalid JSON response from AI', type: 'error' });
        }

        const parsed = JSON.parse(resultText.substring(firstBrace, lastBrace + 1));

        // Mark today as audited for non-VIP user
        if (!authContext.isVip) {
            const todayStr = new Date().toISOString().split('T')[0];
            dailyUserAudits.set(authContext.userId, todayStr);
        }

        return res.status(200).json(parsed);
    } catch (error: any) {
        console.error('API Route Error [coach-analysis]:', error.message || error);
        return res.status(500).json({ error: 'Internal Server Error', type: 'error' });
    }
}
