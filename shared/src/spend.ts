import type { BedrockPrices } from './config.js';

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
}

/**
 * Estimated USD cost of one Bedrock call from its token usage and the configured prices.
 * @param usage Input and output token counts of the call.
 * @param prices Price per 1000 input and output tokens in USD.
 * @returns Estimated cost in USD.
 */
export function estimateAiSpend(usage: TokenUsage, prices: BedrockPrices): number {
  return (usage.inputTokens / 1000) * prices.inputPer1k + (usage.outputTokens / 1000) * prices.outputPer1k;
}

/**
 * True while the cumulative estimated spend is strictly below the cap.
 * @param spentUsd Cumulative estimated spend in USD.
 * @param capUsd Spend cap in USD.
 * @returns True when another call is allowed.
 */
export function aiSpendAllows(spentUsd: number, capUsd: number): boolean {
  return spentUsd < capUsd;
}
