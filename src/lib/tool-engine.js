const INPUT_LIMIT = 50000;
const OUTPUT_LIMIT = 12000;

export const TOOL_REGISTRY = Object.freeze([
  { id: 'text.analyze', name: 'Analyze text', description: 'Count words, characters, lines and headings.', inputLabel: 'Text to analyze', placeholder: 'Paste notes, an essay or project description…' },
  { id: 'text.to_bullets', name: 'Convert lines to bullets', description: 'Turn non-empty lines into a clean Markdown bullet list.', inputLabel: 'Text to convert', placeholder: 'One idea per line…' },
  { id: 'json.validate', name: 'Validate JSON', description: 'Parse JSON and report its top-level structure.', inputLabel: 'JSON document', placeholder: '{"project":"ALLROUNDER AI"}' },
  { id: 'csv.inspect', name: 'Inspect CSV', description: 'Parse a CSV sample and report columns, rows and a preview.', inputLabel: 'CSV data', placeholder: 'name,status\nMission A,active\nMission B,paused' }
]);

function boundedText(value) {
  if (typeof value !== 'string') throw new Error('Tool input must be text.');
  if (!value.trim()) throw new Error('Enter some input first.');
  if (value.length > INPUT_LIMIT) throw new Error(`Input is too large. Maximum: ${INPUT_LIMIT.toLocaleString()} characters.`);
  return value;
}

function parseCsv(source) {
  const rows = []; let row = []; let cell = ''; let quoted = false;
  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    if (quoted) {
      if (ch === '"' && source[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"' && cell.length === 0) quoted = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && source[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      if (row.some(value => value !== '')) rows.push(row);
      row = [];
    } else cell += ch;
  }
  if (quoted) throw new Error('CSV contains an unclosed quoted field.');
  row.push(cell); if (row.some(value => value !== '')) rows.push(row);
  return rows;
}

export function executeTool(toolId, rawInput, now = Date.now()) {
  const input = boundedText(rawInput);
  let result;
  switch (toolId) {
    case 'text.analyze': {
      const words = input.trim().split(/\s+/).filter(Boolean);
      const lines = input.split(/\r?\n/);
      const headings = lines.filter(line => /^#{1,6}\s+/.test(line)).map(line => line.replace(/^#{1,6}\s+/, '').trim()).filter(Boolean).slice(0, 30);
      result = { summary: 'Text analysis completed.', data: { characters: input.length, charactersWithoutWhitespace: input.replace(/\s/g, '').length, words: words.length, lines: lines.length, nonEmptyLines: lines.filter(line => line.trim()).length, headings } };
      break;
    }
    case 'text.to_bullets': {
      const items = input.split(/\r?\n/).map(line => line.trim().replace(/^[-*•]\s*/, '')).filter(Boolean);
      result = { summary: `Converted ${items.length} line(s) into a Markdown list.`, text: items.map(item => `- ${item}`).join('\n'), data: { itemCount: items.length } };
      break;
    }
    case 'json.validate': {
      let parsed;
      try { parsed = JSON.parse(input); } catch (error) { throw new Error(`Invalid JSON: ${String(error.message).slice(0, 180)}`); }
      const type = parsed === null ? 'null' : Array.isArray(parsed) ? 'array' : typeof parsed;
      const keys = type === 'object' && parsed ? Object.keys(parsed).slice(0, 50) : [];
      result = { summary: 'Valid JSON.', data: { topLevelType: type, itemCount: Array.isArray(parsed) ? parsed.length : keys.length, keys } };
      break;
    }
    case 'csv.inspect': {
      const rows = parseCsv(input);
      if (rows.length < 2) throw new Error('CSV needs a header row and at least one data row.');
      const headers = rows[0].map((value, index) => value.trim() || `Column ${index + 1}`).slice(0, 50);
      const dataRows = rows.slice(1, 101);
      const preview = dataRows.slice(0, 3).map(row => Object.fromEntries(headers.slice(0, 12).map((header, index) => [header, String(row[index] ?? '').slice(0, 120)])));
      result = { summary: `CSV inspected: ${rows.length - 1} data row(s), ${headers.length} column(s).`, data: { headers, dataRows: rows.length - 1, inspectedRows: dataRows.length, preview, note: rows.length - 1 > 100 ? 'Preview limited to the first 100 rows.' : '' } };
      break;
    }
    default: throw new Error('Unknown tool. Only registered tools can run.');
  }
  const serialised = JSON.stringify(result);
  if (serialised.length > OUTPUT_LIMIT) throw new Error('Tool output exceeded the safe output limit.');
  return { toolId, status: 'completed', createdAt: now, ...result };
}

export function createToolRun(toolId, input, now = Date.now(), id = globalThis.crypto?.randomUUID?.() || `tool-${now}`) {
  const tool = TOOL_REGISTRY.find(item => item.id === toolId);
  if (!tool) throw new Error('Unknown tool.');
  try {
    const result = executeTool(toolId, input, now);
    return { id, toolId, toolName: tool.name, status: 'completed', input: String(input).slice(0, INPUT_LIMIT), output: result, createdAt: now };
  } catch (error) {
    return { id, toolId, toolName: tool.name, status: 'failed', input: String(input || '').slice(0, INPUT_LIMIT), error: String(error.message || 'Tool failed').slice(0, 240), createdAt: now };
  }
}

export function appendToolRun(runs, run, limit = 20) {
  return [...(Array.isArray(runs) ? runs : []), run].slice(-Math.max(1, Math.min(50, limit)));
}
