'use strict';

// What the chat needs to know about a model it sends requests to. Model ids
// come from Settings (any the API lists), so these are rules over the id,
// with the safe answer for a model they don't know.

/**
 * Takes the server-side refusal fallback (`fallbacks: "default"` under the
 * server-side-fallback-2026-07-01 beta). Haiku 5.5 has none: there a
 * declined request stays declined, and the caller handles it.
 */
const FALLBACK_MODELS = /^claude-(opus-5|sonnet-5-5|fable-5)/;
const FALLBACK_BETA = 'server-side-fallback-2026-07-01';

/** Thinking can be turned off (Haiku 5.5 at effort high or below); Opus 5.5 can't */
const THINKING_OPTIONAL = /^claude-haiku-5/;

/** Takes output_config.effort (the Claude 5 family) */
const EFFORT_MODELS = /^claude-(opus|sonnet|haiku|fable)-5/;

const supportsFallback = (model) => FALLBACK_MODELS.test(String(model || ''));
const thinkingOptional = (model) => THINKING_OPTIONAL.test(String(model || ''));
const supportsEffort = (model) => EFFORT_MODELS.test(String(model || ''));

/** The request fields that turn the fallback on, for a model that takes it */
function fallbackParams(model) {
  return supportsFallback(model) ? { betas: [FALLBACK_BETA], fallbacks: 'default' } : {};
}

module.exports = { supportsFallback, thinkingOptional, supportsEffort, fallbackParams, FALLBACK_BETA };
