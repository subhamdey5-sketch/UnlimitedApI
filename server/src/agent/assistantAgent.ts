import {
  FunctionTool,
  InMemoryRunner,
  LlmAgent,
  isFinalResponse,
  stringifyContent,
  type BaseLlm,
  type ToolInputParameters,
} from '@google/adk';
import crypto from 'node:crypto';
import { z } from 'zod';
import { redactText } from './redactor.js';
import { DEFAULT_GEMINI_MODEL } from './reviewAgent.js';

export const APP_NAVIGATION_ROUTES = [
  '/dashboard',
  '/cto',
  '/settings',
  '/privacy',
  '/terms',
  '/cookies',
  '/login',
  '/signup',
] as const;

export type AppNavigationRoute = (typeof APP_NAVIGATION_ROUTES)[number];

export interface AssistantNavigationSuggestion {
  label: string;
  path: AppNavigationRoute;
  reason?: string;
}

export interface AssistantHistoryMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface RunAssistantChatOptions {
  userId: string;
  message: string;
  currentPath?: string;
  history?: AssistantHistoryMessage[];
  model?: string | BaseLlm;
}

export interface RunAssistantChatResult {
  reply: string;
  navigations: AssistantNavigationSuggestion[];
}

const suggestNavigationSchema = z.object({
  path: z
    .enum(APP_NAVIGATION_ROUTES)
    .describe('The Webplanner route path to navigate to (must be one of the app routes).'),
  label: z
    .string()
    .trim()
    .min(1)
    .max(50)
    .describe('Short button label for the user, e.g. "Open AI CTO Chat" or "Go to Dashboard".'),
  reason: z
    .string()
    .trim()
    .max(160)
    .optional()
    .describe('Optional brief reason why this page helps.'),
});

const ASSISTANT_INSTRUCTION =
  'You are Webplanner Bot, a friendly, concise assistant embedded in the Webplanner app. ' +
  'You help users with two things: (1) normal helpful conversation & quick developer Q&A, and (2) navigating the Webplanner app. ' +
  'Available Webplanner routes: ' +
  '/dashboard (PR Review workspace: submit GitHub PR URLs or upload files, view past review runs), ' +
  '/cto (AI CTO Chat & 7-Workstream Orchestrator: plan architecture across 7 workstreams, chat with AI CTO), ' +
  '/settings (Manage encrypted GitHub token, export your data, delete account), ' +
  '/privacy (Privacy Policy), /terms (Terms of Service), /cookies (Cookie Policy). ' +
  'Whenever the user asks to go somewhere or asks where a feature lives, call suggest_navigation with the matching route(s) and give a short, clear reply. ' +
  'Keep replies concise (1-4 sentences unless more detail is requested). ' +
  'Never invent secrets or pretend to modify GitHub or database records directly.';

function buildPrompt({
  message,
  currentPath,
  history,
}: {
  message: string;
  currentPath?: string;
  history?: AssistantHistoryMessage[];
}): string {
  const lines: string[] = [];
  if (currentPath) {
    lines.push(`Current page: ${currentPath}`);
  }
  if (history && history.length > 0) {
    lines.push('Recent conversation:');
    for (const item of history.slice(-10)) {
      const speaker = item.role === 'user' ? 'User' : 'Assistant';
      lines.push(`${speaker}: ${item.content}`);
    }
  }
  lines.push(`User: ${message}`);
  return lines.join('\n');
}

/**
 * Runs a single turn of the Webplanner navigation & general chat assistant using @google/adk InMemoryRunner.
 * API keys are never passed in code; @google/adk reads GEMINI_API_KEY from .env.
 */
export async function runAssistantChat({
  userId,
  message,
  currentPath,
  history,
  model,
}: RunAssistantChatOptions): Promise<RunAssistantChatResult> {
  const navigations: AssistantNavigationSuggestion[] = [];

  const suggestNavigationTool = new FunctionTool({
    name: 'suggest_navigation',
    description:
      'Suggests one or more clickable navigation links inside Webplanner when the user wants to open a page or find a feature.',
    parameters: suggestNavigationSchema as unknown as ToolInputParameters,
    execute: (args) => {
      const parsed = suggestNavigationSchema.parse(args);
      if (!navigations.some((item) => item.path === parsed.path)) {
        navigations.push({
          path: parsed.path,
          label: parsed.label,
          ...(parsed.reason ? { reason: parsed.reason } : {}),
        });
      }
      return {
        status: 'ok',
        suggestedPath: parsed.path,
        label: parsed.label,
      };
    },
  });

  const agent = new LlmAgent({
    name: 'webplanner_tiny_bot',
    description: 'Compact assistant for Webplanner app navigation and general chat.',
    model: model ?? DEFAULT_GEMINI_MODEL,
    instruction: ASSISTANT_INSTRUCTION,
    tools: [suggestNavigationTool],
    disallowTransferToParent: true,
    disallowTransferToPeers: true,
  });

  const runner = new InMemoryRunner({
    agent,
    appName: 'webplanner-assistant',
  });

  const sessionId = crypto.randomUUID();
  await runner.sessionService.createSession({
    appName: runner.appName,
    userId,
    sessionId,
  });

  const prompt = buildPrompt({ message, currentPath, history });
  let finalReply = '';

  for await (const event of runner.runAsync({
    userId,
    sessionId,
    newMessage: {
      role: 'user',
      parts: [{ text: prompt }],
    },
  })) {
    if (event.errorMessage) {
      throw new Error(event.errorMessage);
    }
    const text = stringifyContent(event).trim();
    if (isFinalResponse(event) && text.length > 0) {
      finalReply = text;
    } else if (finalReply.length === 0 && text.length > 0) {
      finalReply = text;
    }
  }

  const safeReply = redactText(
    finalReply || 'How can I help you navigate Webplanner or answer a question?',
    [],
  );

  return {
    reply: safeReply,
    navigations,
  };
}
