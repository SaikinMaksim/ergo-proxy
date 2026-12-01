// The result's input count excludes cache writes and reads. Keep every field
// separate so a sparse report never becomes an invented total.
export const tokenLabels = {
  input_tokens: 'Uncached input',
  output_tokens: 'Output',
  cache_creation_input_tokens: 'Cache writes',
  cache_read_input_tokens: 'Cache reads'
};

export function reportedTokens(usage) {
  const counts = {};
  for (const key of Object.keys(tokenLabels)) {
    const count = usage?.[key];
    if (Number.isSafeInteger(count) && count >= 0) counts[key] = count;
  }
  return Object.keys(counts).length ? counts : null;
}

export function reportedLimit(info) {
  if (!['allowed','allowed_warning','rejected'].includes(info?.status)) return null;
  const limit = {status:info.status};
  // Claude reports reset times as Unix seconds. Ignore malformed timestamps.
  if (Number.isSafeInteger(info.resetsAt) && info.resetsAt > 0 && info.resetsAt <= 253402300799) {
    limit.resetsAt = info.resetsAt;
  }
  return limit;
}
