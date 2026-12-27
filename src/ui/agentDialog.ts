import { native } from '../platform/native';
import { h, icon, toast } from './dom';

/** A line of text to copy, with its button. */
function copyable(label: string, text: string): HTMLElement {
  const copy = h('button', { class: 'btn btn-small', type: 'button', onclick: async () => {
    await navigator.clipboard.writeText(text);
    toast('Copiado.');
  } }, 'Copiar');
  return h('div', { class: 'copy-block' },
    h('div', { class: 'copy-head' }, h('span', { class: 'field-label' }, label), copy),
    h('pre', { class: 'copy-text' }, text));
}

/**
 * Explains how to let an AI agent drive the app. MCP is the protocol agents such as
 * Claude Code use to reach other programs: the agent starts a small program that ships
 * with Second Shot, and that program talks to the app while it is open.
 */
export async function openAgentDialog(): Promise<void> {
  const { enabled, proxyPath } = await native.agents.info();
  const config = JSON.stringify({ mcpServers: { 'second-shot': { command: 'node', args: [proxyPath] } } }, null, 2);
  const dialog = h('dialog', { class: 'dialog dialog-wide' },
    h('h2', null, 'Conectar un agente'),
    h('p', { class: 'note' }, 'Un agente de IA (Claude Code, Claude Desktop, Codex…) puede manejar Second Shot por ti: importar, montar, reencuadrar, etalonar, rotular, subtitular y exportar. Lo que haga lo ves al momento y se deshace con ⌘Z, como cualquier otro cambio.'),
    !enabled && h('p', { class: 'note note-warn' }, 'Ahora mismo el control por agentes está apagado. Se enciende en Archivo, «Permitir el control por agentes».'),
    copyable('En Claude Code, una sola vez', `claude mcp add second-shot -- node "${proxyPath}"`),
    copyable('En otros agentes, en su configuración de servidores MCP', config),
    h('p', { class: 'note' }, 'Solo funciona con Second Shot abierto y solo desde programas de tu usuario en este Mac: nada escucha en la red.'),
    h('div', { class: 'dialog-actions' }, h('button', { class: 'btn btn-accent', type: 'button', onclick: () => close() }, icon('close'), 'Cerrar')),
  );
  const close = () => { dialog.close(); dialog.remove(); };
  dialog.addEventListener('cancel', close);
  document.body.append(dialog);
  dialog.showModal();
}
