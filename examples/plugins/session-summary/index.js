async function update() {
  const list = await termix.terminals.list();
  await termix.panels.set('Session summary', `${list.length} terminal(s)\n${list.map((t) => `- ${t.title}`).join('\n')}`);
}
termix.commands.register('refresh', 'Refresh session summary', update);
update();
