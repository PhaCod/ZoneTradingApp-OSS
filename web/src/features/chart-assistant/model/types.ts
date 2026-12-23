import { z } from 'zod';
import type { PineResult } from '../../pine/runtime/types.ts';
import type { KnowledgeSource } from './trading-api.ts';

export type Provider = 'openai' | 'claude' | 'gemini';
export type Connection = { apiKey: string; model: string };
export type Connections = Record<Provider, Connection>;
export type ChatMessage = { role: 'user' | 'assistant'; content: string };

export const drawingProposal = z
  .object({
    operation: z.enum(['add', 'update', 'remove']),
    id: z.string().max(160).optional(),
    type: z.enum(['horizontal', 'trendline', 'rectangle', 'text', 'vertical']).optional(),
    price: z.number().finite().optional(),
    price2: z.number().finite().optional(),
    time: z.number().positive().max(4_200_000_000).optional(),
    time2: z.number().positive().max(4_200_000_000).optional(),
    text: z.string().max(500).optional(),
    color: z
      .string()
      .regex(/^#[\da-fA-F]{6}$/)
      .optional(),
    width: z.number().min(0.5).max(4).optional(),
    lineStyle: z.enum(['solid', 'dashed', 'dotted']).optional(),
    fillColor: z
      .string()
      .regex(/^#[\da-fA-F]{6}$/)
      .optional(),
    fillOpacity: z.number().min(0).max(1).optional(),
    extendFromCurrent: z.boolean().optional(),
    extendBars: z.number().int().min(0).max(200).optional(),
    /** Additive: ID of a candle-verified fact of the target pane (context.analysisFacts). */
    factId: z
      .string()
      .regex(/^[A-Za-z0-9_.-]{1,40}$/)
      .optional(),
  })
  .strict();
export const assistantProposal = z
  .object({
    message: z.string().min(1).max(40_000),
    pine: z
      .object({
        source: z.string().min(1).max(200_000),
        title: z.string().max(200).optional(),
      })
      .strict()
      .nullish(),
    drawings: z.array(drawingProposal).max(20).default([]),
  })
  .strict();
export type DrawingProposal = z.infer<typeof drawingProposal>;
export type Proposal = z.infer<typeof assistantProposal>;
export type AssistantTurn = {
  id: string;
  prompt: string;
  modelLabel?: string;
  /** Count of new drawings Core removed because captured data did not support them. */
  screenedDrawings?: number;
  streamingText?: string;
  sources?: KnowledgeSource[];
  proposal?: Proposal;
  compile?: PineResult;
  /** Deterministic pre-repair passes applied to the shown Pine source. */
  pineFixes?: string[];
  /** Automatic model repair calls used for the shown Pine source (0-2). */
  pineRepairs?: number;
  /** True when the Worker also ran the script on the target pane's candles. */
  pineValidated?: boolean;
  /** The test run succeeded but drew nothing on the bounded candle snapshot. */
  pineEmptyOutput?: boolean;
  error?: string;
  drawingApplied?: boolean;
  pineApplied?: boolean;
};

export function parseProposal(text: string): Proposal {
  const raw = text
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '');

  return assistantProposal.parse(JSON.parse(raw));
}
