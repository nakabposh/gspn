import express from 'express';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { Type } from '@google/genai';
import { getGeminiClient, withGeminiRetry, formatGeminiError } from './server/gemini.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
// DEV SERVER MUST RUN ON PORT 3000 (proxy target for container nginx)
const PORT = 3000;

// Support JSON with large body size for base64 image uploads
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ extended: true, limit: '50mb' }));

// Health check endpoints for Cloud Run & container orchestration
app.get(['/health', '/healthz', '/_health', '/api/health'], (req, res) => {
  res.status(200).json({ status: 'ok', uptime: process.uptime(), timestamp: new Date().toISOString() });
});

// Serve static assets and html files directly
app.use(express.static(__dirname, {
  extensions: ['html', 'htm']
}));

// Structured response schema for GSPN screenshot extraction
const extractImageResponseSchema = {
  type: Type.OBJECT,
  properties: {
    type: { type: Type.STRING },
    records: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          no: { type: Type.INTEGER },
          so: { type: Type.STRING },
          ascJob: { type: Type.STRING },
          model: { type: Type.STRING },
          product: { type: Type.STRING },
          customer: { type: Type.STRING },
          city: { type: Type.STRING },
          svcType: { type: Type.STRING },
          status: { type: Type.STRING },
        },
      },
    },
    summaryRows: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          category: { type: Type.STRING },
          mrng: { type: Type.NUMBER },
          flow: { type: Type.NUMBER },
          workload: { type: Type.NUMBER },
          current: { type: Type.NUMBER },
          closed: { type: Type.NUMBER },
          closerPct: { type: Type.NUMBER },
        },
      },
    },
    detectedCount: { type: Type.INTEGER },
  },
};

// API endpoint for image extraction (pasted screenshots / photos of GSPN tables)
app.post('/api/extract-image', async (req, res) => {
  try {
    const { image, mimeType } = req.body || {};
    if (!image || typeof image !== 'string') {
      return res.status(400).json({ error: 'No image provided' });
    }

    const ai = getGeminiClient();

    // Detect MIME type from data URI if present and strip data URI scheme prefix
    const dataUriMatch = image.match(/^data:([^;]+);base64,/i);
    const resolvedMimeType =
      (dataUriMatch && dataUriMatch[1]) ||
      (typeof mimeType === 'string' && mimeType.trim()) ||
      'image/jpeg';
    const base64Data = image.replace(/^data:[^;]+;base64,/i, '').trim();

    if (!base64Data) {
      return res.status(400).json({ error: 'Empty image payload' });
    }

    const promptText = `You are an expert Samsung Service Portal (GSPN) data extractor.
Analyze this image. It contains either:
1) A GSPN service order call grid or report table (2-row or 1-row table with SO numbers, customer, model, service types).
2) A Closure Tracking Report table with categories (REF, WM, AC, MWO, CTV, AUD, DW, HHP, IT, IIDM, CC) and numbers for Morning, Flow, Workload, Current, Closed.

Extract ALL calls and rows with 100% accuracy. Do NOT miss or drop any call.
Return strict JSON with keys: "type", "records", "summaryRows", and "detectedCount".`;

    const response = await withGeminiRetry(() =>
      ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: {
          parts: [
            {
              inlineData: {
                mimeType: resolvedMimeType,
                data: base64Data,
              },
            },
            {
              text: promptText,
            },
          ],
        },
        config: {
          responseMimeType: 'application/json',
          responseSchema: extractImageResponseSchema,
        },
      })
    );

    const resultText = (response.text ?? '').trim();
    if (!resultText) {
      return res.status(502).json({ error: 'Empty response returned from Gemini API' });
    }

    const parsedData = JSON.parse(resultText);
    return res.json(parsedData);
  } catch (err: any) {
    console.error('Error in /api/extract-image:', err);
    const { status, message } = formatGeminiError(err);
    return res.status(status).json({ error: message });
  }
});

// API endpoint for Universal Context
app.get(['/api/context', '/api/branches'], (req, res) => {
  res.sendFile(path.join(__dirname, 'context', 'context.json'));
});

// Manpower JSON API: Auto-get and save manpower details
const MANPOWER_FILE = path.join(__dirname, 'context', 'manpower.json');

app.get('/api/manpower', (req, res) => {
  try {
    if (fs.existsSync(MANPOWER_FILE)) {
      const data = fs.readFileSync(MANPOWER_FILE, 'utf8');
      return res.json({ success: true, data: JSON.parse(data), source: 'server_disk', lastModified: fs.statSync(MANPOWER_FILE).mtime });
    }
    return res.json({ success: true, data: [], source: 'empty' });
  } catch (err: any) {
    console.error('Error reading manpower.json:', err);
    return res.status(500).json({ success: false, error: err.message });
  }
});

app.post('/api/manpower', (req, res) => {
  try {
    const list = Array.isArray(req.body) ? req.body : (req.body.manpower || req.body.data || []);
    const dir = path.dirname(MANPOWER_FILE);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    fs.writeFileSync(MANPOWER_FILE, JSON.stringify(list, null, 2), 'utf8');
    return res.json({ success: true, count: list.length, timestamp: new Date().toISOString() });
  } catch (err: any) {
    console.error('Error saving manpower.json:', err);
    return res.status(500).json({ success: false, error: err.message });
  }
});

// Root route
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

// 404 Fallback for unmatched routes
app.use((req, res) => {
  res.status(404).sendFile(path.join(__dirname, '404.html'));
});

// Primary listener (required for AI Studio Dev Nginx proxy on port 3000)
const server = app.listen(PORT, '0.0.0.0', () => {
  console.log(`Server listening on http://0.0.0.0:${PORT}`);
  console.log(`  > Local:   http://localhost:${PORT}/`);
  console.log(`  > Network: http://0.0.0.0:${PORT}/`);
});

server.on('error', (err: any) => {
  if (err.code === 'EADDRINUSE') {
    console.log(`Port ${PORT} already in use, primary process active.`);
  } else {
    console.error(`Server error on port ${PORT}:`, err);
  }
});
