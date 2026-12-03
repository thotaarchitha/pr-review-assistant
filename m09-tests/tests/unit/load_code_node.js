// small helper so the n8n Code node source can run outside n8n
// it fakes $input, $('Node name') and $execution - nothing else is needed by these two nodes
const fs = require('fs');
const path = require('path');

function runCodeNode(file, { input, nodes = {}, executionId = 'unit' }) {
  const src = fs.readFileSync(path.join(__dirname, '..', '..', 'src', file), 'utf8');
  const fn = new Function('$input', '$', '$execution', src);
  const $input = { first: () => ({ json: input }) };
  const $ = (name) => {
    if (!(name in nodes)) throw new Error('test did not mock node: ' + name);
    return { first: () => ({ json: nodes[name] }) };
  };
  const out = fn($input, $, { id: executionId });
  return out[0].json;
}

module.exports = { runCodeNode };
