'use strict';
function mockAccounts() {
  const rows = ['prolite', 'plus'].map((plan, i) => ({
    agent: 'codex', plan, user: 'demo' + (i + 1) + '@example.com', active: !i, on: true,
  }));
  return async args => {
    if (args.join(' ') === 'accounts codex --json') return JSON.stringify(rows);
    if (args.slice(0,3).join(' ') !== 'accounts switch codex' || !rows.some(a => a.user === args[3]))
      throw new Error('Unexpected test command');
    for (const row of rows) row.active = row.user === args[3];
    return '';
  };
}
module.exports = {mockAccounts};
