export const GEMINI_MODELS = [
    'gemini-4-hydrogen',
    'gemini-3.8-flash',
    'gemini-3.5-flash-lite',
] as const;

export type GeminiThinkingLevel = 'LOW' | 'MEDIUM' | 'HIGH';

export interface GeminiPart {
    text?: string;
    inline_data?: {
        mime_type: string;
        data: string;
    };
}

interface GeminiCandidate {
    content?: {
        parts?: Array<{ text?: string }>;
    };
}

interface GeminiResponse {
    candidates?: GeminiCandidate[];
}

export interface GeminiCallOptions {
    apiKey: string;
    systemInstruction: string;
    parts: GeminiPart[];
    thinkingLevel: GeminiThinkingLevel;
    responseJsonSchema?: Record<string, unknown>;
    logTag: string;
    timeoutMs?: number;
}

export type GeminiCallResult =
    | { ok: true; text: string; model: string }
    | { ok: false; status: number; lastError: string };

/**
 * Call Gemini REST generateContent across the fallback model chain using unified
 * JSON structured output and thinking_level configuration.
 */
export async function callGeminiJson(options: GeminiCallOptions): Promise<GeminiCallResult> {
    const {
        apiKey,
        systemInstruction,
        parts,
        thinkingLevel,
        responseJsonSchema,
        logTag,
        timeoutMs = 28_000,
    } = options;

    const generationConfig: Record<string, unknown> = {
        responseMimeType: 'application/json',
        thinkingConfig: { thinkingLevel },
    };
    if (responseJsonSchema) {
        generationConfig.responseJsonSchema = responseJsonSchema;
    }

    const requestBody = JSON.stringify({
        system_instruction: {
            parts: [{ text: systemInstruction }],
        },
        contents: [{ parts }],
        generationConfig,
    });

    let lastError = '';
    let lastStatus = 503;

    for (const model of GEMINI_MODELS) {
        console.log(`[${logTag}] Trying model: ${model} (thinking=${thinkingLevel})`);
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);

        try {
            const resp = await fetch(
                `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`,
                {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: requestBody,
                    signal: controller.signal,
                }
            );

            if (!resp.ok) {
                lastStatus = resp.status;
                lastError = await resp.text();
                console.warn(`[${logTag}] Model ${model} failed (${resp.status}):`, lastError);
                continue;
            }

            const data = (await resp.json()) as GeminiResponse;
            const candidate = data.candidates?.[0];
            const textPart = candidate?.content?.parts?.find((p) => typeof p.text === 'string' && p.text.length > 0);

            if (!textPart?.text) {
                lastStatus = 500;
                lastError = 'No text returned from AI';
                console.warn(`[${logTag}] Model ${model} returned empty text:`, JSON.stringify(data));
                continue;
            }

            return { ok: true, text: textPart.text, model };
        } catch (err: unknown) {
            lastStatus = 503;
            lastError = err instanceof Error ? err.message : String(err);
            console.warn(`[${logTag}] Model ${model} exception:`, lastError);
        } finally {
            clearTimeout(timer);
        }
    }

    return { ok: false, status: lastStatus, lastError };
}

/** Extract the outermost JSON object from a model text response. */
export function extractJsonObject<T = Record<string, unknown>>(resultText: string): T {
    const firstBrace = resultText.indexOf('{');
    const lastBrace = resultText.lastIndexOf('}');
    if (firstBrace === -1 || lastBrace === -1 || lastBrace < firstBrace) {
        throw new Error('No JSON object braces found in response');
    }
    return JSON.parse(resultText.substring(firstBrace, lastBrace + 1)) as T;
}
