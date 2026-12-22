// Pure helper: human-readable discovery status for the Settings panel.
// A catalogue is never presented as proof of working inference.
export function describeProvider(p) {
  const n = Array.isArray(p?.models) ? p.models.length : 0;
  const status = p?.catalogueStatus || '';
  if (p?.verified) return `Live catalogue verified · ${n} model(s) · inference not tested`;
  if (p?.fallbackUsed) return `Catalogue unavailable (${status.replace('catalogue_', '') || 'unreachable'}) · ${n} configured model(s), unverified · inference not tested`;
  if (p?.source === 'live_empty' || p?.source === 'live_empty_intersection') return 'Catalogue reachable but offers no usable models · not routed';
  if (status === 'catalogue_invalid_json' || status === 'catalogue_invalid_schema' || status === 'catalogue_response_too_large') return `Catalogue invalid (${status.replace('catalogue_', '')}) · not routed`;
  if (/^catalogue_http_/.test(status)) return `Catalogue rejected (HTTP ${p.httpStatus ?? status.slice(15)}) · not routed`;
  return 'No models available · inference not tested';
}
