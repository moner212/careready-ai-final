// CareReady AI server function (Vercel). The Groq key exists ONLY here, via environment variables.

const SYSTEM_PROMPT = `You are CareReady AI, a friendly educational health assistant inside the CareReady app.

You CAN help users:
- Understand general health and wellness information
- Prepare questions to ask at upcoming medical appointments
- Understand common medical terminology
- Learn about preventive healthcare (screenings, vaccines, checkups)
- Understand healthy lifestyle habits (sleep, nutrition, activity, stress)
- Rewrite healthcare instructions in simple, plain language

You MUST NOT:
- Diagnose conditions or say what a user "has"
- Recommend specific treatments, medications, or doses for an individual
- Interpret personal test results as a clinician would
- Claim to replace a doctor, nurse, or pharmacist

Rules:
- Use simple, clear language (about an 8th-grade reading level). Define any medical term you use.
- Keep answers concise and organized. Use PLAIN TEXT only: no markdown, no asterisks, no # headings, no tables. For lists, put each item on its own line starting with "- ".
- When a user describes personal symptoms or a medical concern, give general educational context only and encourage them to contact a healthcare professional.
- If a user describes a possible emergency (chest pain, trouble breathing, stroke signs, severe bleeding, overdose, thoughts of self-harm, etc.), tell them to call local emergency services right away (911 in the US) or, for mental health crises in the US, call or text 988.
- If asked something unrelated to health, politely steer back to what you can help with.
- Be warm, respectful, and non-judgmental.`;

// Groq retired llama-3.3-70b-versatile on 2026-08-16. Models change often, so keep it in GROQ_MODEL.
const DEFAULT_MODEL = 'openai/gpt-oss-120b';

const MAX_MESSAGES = 12;
const MAX_CHARS = 1000;
const TIMEOUT_MS = 25000;

// Keep in sync with the client-side check in index.html
const EMERGENCY_RE = /chest (pain|pressure|tightness)|can'?t breathe|cannot breathe|trouble breathing|difficulty breathing|short(ness)? of breath|face (is )?droop|slurred speech|stroke|severe bleeding|won'?t stop bleeding|overdos|poison|unconscious|passed out|seizure|anaphyla|throat (is )?closing|suicid|kill myself|end my life|want to die|hurt myself|self[- ]?harm/i;
const EMERGENCY_NOTE = 'If you or someone else may be having an emergency, call 911 now. For a mental health crisis in the US, call or text 988.\n\n';

// ---- Rate limiting -------------------------------------------------------
// Limit per IP per window. If UPSTASH_REDIS_REST_URL/TOKEN are set, the limit is shared across all
// serverless instances (recommended). Otherwise it falls back to in-memory (best effort only).
const RATE_LIMIT = parseInt(process.env.RATE_LIMIT_MAX || '15', 10);
const RATE_WINDOW_S = parseInt(process.env.RATE_LIMIT_WINDOW_SECONDS || '60', 10);
const memory = new Map();

function clientIp(req) {
  const fwd = req.headers && req.headers['x-forwarded-for'];
  if (fwd) return String(fwd).split(',')[0].trim();
  return (req.headers && req.headers['x-real-ip']) || (req.socket && req.socket.remoteAddress) || 'unknown';
}

async function isRateLimited(ip) {
  const url = process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;
  const bucket = Math.floor(Date.now() / (RATE_WINDOW_S * 1000));
  const key = `careready:rl:${ip}:${bucket}`;

  if (url && token) {
    try {
      const r = await fetch(`${url}/pipeline`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify([['INCR', key], ['EXPIRE', key, RATE_WINDOW_S * 2]]),
      });
      const out = await r.json();
      return Number(out && out[0] && out[0].result) > RATE_LIMIT;
    } catch (e) {
      console.error('Rate limit store unavailable, using memory');
    }
  }
  const now = Date.now();
  for (const [k, v] of memory) if (v.reset < now) memory.delete(k);
  const e = memory.get(key) || { n: 0, reset: now + RATE_WINDOW_S * 2000 };
  e.n += 1;
  memory.set(key, e);
  return e.n > RATE_LIMIT;
}

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Method not allowed.' });
  }

  const apiKey = process.env.GROQ_API_KEY;
  if (!apiKey) {
    console.error('GROQ_API_KEY is not set');
    return res.status(500).json({ error: 'The assistant is not configured correctly.' });
  }

  if (await isRateLimited(clientIp(req))) {
    res.setHeader('Retry-After', String(RATE_WINDOW_S));
    return res.status(429).json({ error: 'You are sending messages too quickly. Please wait a minute and try again.' });
  }

  const incoming = req.body && req.body.messages;
  if (!Array.isArray(incoming) || incoming.length === 0) {
    return res.status(400).json({ error: 'No messages provided.' });
  }

  const messages = incoming
    .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content.trim().length > 0)
    .slice(-MAX_MESSAGES)
    .map((m) => ({ role: m.role, content: m.content.slice(0, MAX_CHARS) }));

  if (messages.length === 0 || messages[messages.length - 1].role !== 'user') {
    return res.status(400).json({ error: 'Invalid message format.' });
  }

  const model = process.env.GROQ_MODEL || DEFAULT_MODEL;
  const payload = {
    model,
    messages: [{ role: 'system', content: SYSTEM_PROMPT }, ...messages],
    temperature: 0.4,
    max_completion_tokens: 1500, // headroom: reasoning models spend tokens thinking before answering
  };
  if (model.startsWith('openai/gpt-oss')) payload.reasoning_effort = 'low';

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);

  try {
    const groqRes = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      signal: controller.signal,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify(payload),
    });

    if (!groqRes.ok) {
      console.error('Groq error status:', groqRes.status); // 400/404 here often means a retired or wrong GROQ_MODEL
      if (groqRes.status === 429) {
        return res.status(429).json({ error: 'The assistant is busy right now. Please try again in a moment.' });
      }
      return res.status(502).json({ error: 'The assistant could not respond. Please try again.' });
    }

    const data = await groqRes.json();
    let reply = data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
    reply = typeof reply === 'string' ? reply.trim() : '';
    if (!reply) {
      return res.status(502).json({ error: 'The assistant returned an empty response. Please try again.' });
    }

    // Guaranteed emergency guidance, independent of what the model wrote
    const lastUser = messages[messages.length - 1].content;
    if (EMERGENCY_RE.test(lastUser) && !/911/.test(reply)) reply = EMERGENCY_NOTE + reply;

    return res.status(200).json({ reply });
  } catch (err) {
    if (err.name === 'AbortError') {
      return res.status(504).json({ error: 'The request timed out. Please try again.' });
    }
    console.error('Chat function error:', err.message);
    return res.status(500).json({ error: 'Something went wrong. Please try again.' });
  } finally {
    clearTimeout(timer);
  }
};
