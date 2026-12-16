import { GoogleGenAI } from '@google/genai';
import { NextRequest, NextResponse } from 'next/server';

const copilotSchema = {
  type: 'object',
  properties: {
    summary: {
      type: 'string',
      description: 'Concise 1-2 sentence executive diagnosis of the user PC state.',
    },
    primaryCause: {
      type: 'string',
      description: 'Primary root cause identified from telemetry (e.g., Chrome Memory Pressure).',
    },
    secondaryCause: {
      type: 'string',
      description: 'Secondary contributing factor (e.g., 4 Enabled Startup Apps).',
    },
    confidencePct: {
      type: 'integer',
      description: 'Diagnostic confidence percentage between 70 and 99.',
    },
    potentialImprovement: {
      type: 'string',
      description: 'Expected measurable gain (e.g., 3.5 GB RAM + 18s boot).',
    },
    findings: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          component: { type: 'string' },
          usage: { type: 'string' },
          detail: { type: 'string' },
        },
        required: ['component', 'usage', 'detail'],
      },
    },
    suggestedActions: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          label: { type: 'string' },
          description: { type: 'string' },
          actionType: {
            type: 'string',
            description:
              'One of: optimize_all, optimize_process, clean_storage, organize_desktop, disable_startup',
          },
          targetId: {
            type: 'string',
            description:
              'Optional process id (chrome, vscode, teams, discord, search) or startup app id (su-steam, su-adobe, su-teams, su-discord).',
          },
          estimatedGain: { type: 'string' },
        },
        required: ['id', 'label', 'description', 'actionType', 'estimatedGain'],
      },
    },
  },
  required: [
    'summary',
    'primaryCause',
    'secondaryCause',
    'confidencePct',
    'potentialImprovement',
    'findings',
    'suggestedActions',
  ],
};

export async function POST(req: NextRequest) {
  try {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      return NextResponse.json(
        {
          error:
            'GEMINI_API_KEY is not configured. Add it in Settings > Secrets to enable live Gemini Copilot diagnostics.',
        },
        { status: 503 },
      );
    }

    const body = (await req.json()) as {
      question?: string;
      snapshot?: unknown;
    };

    const question = typeof body?.question === 'string' ? body.question.trim() : '';
    if (!question) {
      return NextResponse.json(
        { error: 'Please enter a diagnostic question or command for Cortex Copilot.' },
        { status: 400 },
      );
    }

    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });

    const systemInstruction = `You are CortexOS Copilot, a Tier-1 AI Desktop Operating Layer ("Jarvis for Windows").
Analyze the provided live Windows system telemetry snapshot and answer the operator's question or natural-language command with crisp, accurate engineering precision.
Only cite numbers, process IDs, startup app IDs, and storage values present in the snapshot.
Valid actionType values for suggestedActions are strictly:
- "optimize_all" (optimizes all high-impact processes and memory leaks)
- "optimize_process" (with targetId from snapshot processes, e.g. "chrome", "vscode", "teams", "discord", "search")
- "clean_storage" (executes smart cleanup of temp/cache/duplicates)
- "organize_desktop" (sorts scattered desktop files into clean folders)
- "disable_startup" (with targetId from snapshot startup apps, e.g. "su-steam", "su-adobe", "su-teams", "su-discord")
Provide 1 to 3 high-leverage suggestedActions directly relevant to the user's request.`;

    const promptInput = `Operator Request: ${question}

Live System Telemetry Snapshot (JSON):
${JSON.stringify(body.snapshot ?? {}, null, 2)}`;

    const interaction = await ai.interactions.create({
      model: 'gemini-3.5-flash-lite',
      input: promptInput,
      system_instruction: systemInstruction,
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: copilotSchema,
      },
      store: false,
    });

    const rawText = interaction.output_text?.trim();
    if (!rawText) {
      return NextResponse.json(
        { error: 'Copilot returned an empty response. Please retry.' },
        { status: 502 },
      );
    }

    const parsed = JSON.parse(rawText);
    return NextResponse.json({ analysis: parsed });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unexpected Copilot service error.';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
