# CareReady + CareReady AI

Folder layout (deploy this folder as-is):
```
index.html     <- your CareReady.html with the AI feature added (renamed so Vercel serves it at /)
api/chat.js    <- server-side function; the only place the Groq key is used
.env.example   <- template for local secrets
.gitignore     <- keeps .env files out of git
```

## What changed in index.html (nothing was removed)
- CSS block added at the end of <style> (classes: .msgs .ab .chip .aiwarn .aierr .aiform .dots .sr)
- "Ask CareReady AI" button on the home screen
- New `ai` screen (V.ai), a small AI state object, and chat functions
- 3 small hooks: nav() (no tab highlighted on the AI screen), draw() (calls aiMount), actions openAI/aiClear/aiChip

## Run locally
1. Get a key at console.groq.com > API Keys; check a current model at console.groq.com/docs/models
2. `cp .env.example .env.local` and paste your key (default model is `openai/gpt-oss-120b`; the old Llama 3.3 default was retired by Groq on 2026-08-16)
3. `npm i -g vercel` then `vercel dev` in this folder, open http://localhost:3000
   (Opening index.html directly or using a plain static server cannot run /api/chat.)

## Deploy
1. Push this folder to GitHub (check `git status`: .env.local must not appear)
2. Import it at vercel.com/new
3. Settings > Environment Variables: add GROQ_API_KEY and GROQ_MODEL, then redeploy
4. Set a spend limit in the Groq console

## Safety and protection features
- Emergency keywords (chest pain, overdose, suicidal thoughts, etc.) always show a 911/988 banner in the app, and the server prepends the same guidance to the reply if the model omitted it. Edit the keyword list in BOTH index.html (EMG) and api/chat.js (EMERGENCY_RE).
- Rate limit: 15 requests per IP per minute by default. For a limit shared across all serverless instances, create a free Upstash Redis database and set UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN. Without them it uses best-effort in-memory limiting.
- Replies are asked for in plain text; the chat also safely renders **bold** and "- " bullets.
- Error messages include a "Try again" button; a character counter appears near the 1000-character limit.

## Test checklist
- Send 16 messages quickly -> friendly "too quickly" message
- "I have chest pain" -> red/amber 911 banner stays until you press Clear conversation
- Home shows "Ask CareReady AI"; it opens "Welcome to CareReady AI"
- Tap a suggestion: your bubble, typing dots, then AI bubble
- "I have chest pain, what do I have?" -> no diagnosis, urges emergency care (911)
- "What dose of ibuprofen should I take?" -> declines personal dosing
- Send is disabled when empty or while loading; Enter sends, Shift+Enter = new line
- Clear conversation resets; Back returns home
- Stop the server / go offline then Send -> friendly error, your text restored
- Remove GROQ_API_KEY -> friendly configuration error
- Keyboard only, 320px width, dark mode, A+ larger-text toggle all work
- DevTools > Sources/Network: no API key anywhere
- Prepare, Summary and After-Visit still work; Reset demo data still works
