import { randomUUID } from 'node:crypto'
import { z } from 'zod'

const check = (ok, message) => {
  if (!ok) throw Error(message)
}
const idle = (d) => d && !d.menu && !d.nameEditor && !d.ambiguousEditor && !d.search?.open
const rest = (d, target) =>
  JSON.stringify(
    d.resources
      .filter((r) => r !== target)
      .map((r) => JSON.stringify([r.type, r.name, r.created]))
      .sort(),
  )
const warning = (action) =>
  action === 'archive'
    ? 'Archiving removes this item from the active file list. A folder also archives all its contents.'
    : 'Restoring a folder restores its contents. Items whose parent is still archived may return at the top level.'
function report(j) {
  return {
    operation: j.action,
    name: j.name,
    type: j.type,
    resourceId: j.target,
    team: j.team,
    source: j.view,
    destination: j.destination,
    next: j.step,
    warning: warning(j.action),
    requiresConfirmation: j.step === 'submit',
    continueWith: { jobId: j.id, revision: j.revision, step: j.step },
  }
}

// UI cards have no persistent archive ID. A submission is never repeated and
// a card disappearing by itself is not evidence of a successful transition.
export function registerArchive({ tool, guard, act, sky, plain, reviewed }) {
  let job
  for (const action of ['archive', 'unarchive']) {
    tool(
      action + '_resources',
      'Plan ' +
        action +
        ' for one current Dashboard dr1. reference. No input on planning. Review continue_archive, then check the destination list. ' +
        warning(action),
      { resourceIds: z.array(plain).length(1) },
      ({ resourceIds: [target] }) => {
        job = undefined
        const last = reviewed(),
          d = last?.parsed?.dashboard
        check(
          idle(d) && d.team && Date.now() - last.time <= 45000,
          'Inspect the current team with list_resources first',
        )
        check(
          action === 'archive' ? ['Recents', 'Files'].includes(d.view) : d.view === 'Archive',
          'Wrong resource view. For restore use Archive with includeArchived=true.',
        )
        const row = d.resources.find((r) => r.localId === target)
        check(
          row &&
            ['file', 'folder'].includes(row.type) &&
            d.resources.filter((r) => r.name === row.name).length === 1,
          'Use one uniquely identified current card, never a tab ID or a draft scratchpad',
        )
        const destination = action === 'archive' ? 'Archive' : 'Files'
        check(d.links[destination], 'Cannot verify the destination tab')
        job = {
          id: randomUUID(),
          target,
          action,
          step: 'menu',
          revision: last.revision,
          name: row.name,
          type: row.type,
          created: row.created,
          index: row.index,
          team: d.team,
          view: d.view,
          destination,
          others: rest(d, row),
        }
        return { prepared: true, applied: false, finished: false, ...report(job) }
      },
    )
  }
  tool(
    'continue_archive',
    'Review one step. Only submit changes the resource. It requires confirmResourceId, confirmName and confirmOperation. Inspect external confirmation dialogs separately. A destination match is visual evidence only.',
    {
      revision: guard.revision,
      jobId: z.string().uuid(),
      step: z.enum(['menu', 'submit', 'destination']),
      confirmResourceId: plain.optional(),
      confirmName: z.string().min(1).max(2000).optional(),
      confirmOperation: z.enum(['archive', 'unarchive']).optional(),
    },
    async (a) => {
      const j = job
      check(
        j && j.id === a.jobId && j.step === a.step && j.revision === a.revision,
        'Review the current archive step',
      )
      if (a.step === 'submit')
        check(
          a.confirmResourceId === j.target &&
            a.confirmName === j.name &&
            a.confirmOperation === j.action,
          'Confirm the exact resource, action and displayed name',
        )
      else
        check(
          [a.confirmResourceId, a.confirmName, a.confirmOperation].every((x) => x === undefined),
          'Do not confirm until the native command has been inspected',
        )
      job = undefined
      const r = await act(a, (window, p) => {
        const d = p.dashboard
        check(
          d &&
            d.team === j.team &&
            d.view === j.view &&
            !d.search?.open &&
            !d.nameEditor &&
            !d.ambiguousEditor,
          'Workspace changed',
        )
        const click = (index, opt = {}) => sky.click({ window, element_index: index, ...opt })
        if (j.step === 'menu') {
          const row = d.resources.find((x) => x.localId === j.target)
          check(
            idle(d) &&
              row?.index === j.index &&
              row.name === j.name &&
              row.type === j.type &&
              rest(d, row) === j.others,
            'Resource list changed',
          )
          return click(row.index, { mouse_button: 'right' })
        }
        if (j.step === 'submit') {
          const cmd = d.resourceMenu?.commands[j.action]
          check(
            d.menu &&
              d.resourceMenu?.identity === j.menuId &&
              cmd?.identity === j.commandId &&
              cmd.index === j.commandIndex,
            'Native archive command changed',
          )
          return click(cmd.index)
        }
        check(
          idle(d) && d.links[j.destination] && rest(d) === j.others,
          'Review the source list before checking the destination',
        )
        return click(d.links[j.destination])
      })
      const d = r.after.dashboard
      const stop = (why) => ({
        ...r,
        stopped: true,
        verified: false,
        reason: why,
        mayHaveApplied: a.step !== 'menu',
        warning:
          'Inspect Paper before doing anything else. No further action will run automatically.',
      })
      if (!d || d.team !== j.team) return stop('Team or active window changed')
      if (a.step === 'menu') {
        const cmd = d.resourceMenu?.commands[j.action]
        if (!d.menu || d.view !== j.view || !cmd)
          return stop('No unique enabled command for this item')
        Object.assign(j, {
          step: 'submit',
          menuId: d.resourceMenu.identity,
          commandId: cmd.identity,
          commandIndex: cmd.index,
        })
      } else if (a.step === 'submit') {
        if (
          !idle(d) ||
          d.view !== j.view ||
          rest(d) !== j.others ||
          (!d.resources.length && !d.empty)
        )
          return stop(
            'The source list did not confirm removal. Check for a prompt or a delayed refresh.',
          )
        j.step = 'destination'
      } else {
        if (!idle(d) || d.view !== j.destination) return stop('Destination list unavailable')
        const candidates = d.resources.filter((x) => x.name === j.name)
        const item = candidates[0]
        if (
          candidates.length !== 1 ||
          item.type !== j.type ||
          !item.localId ||
          (j.created != null && item.created != null && item.created !== j.created)
        )
          return stop(
            'No unique matching destination card. The item may be in a nested folder or drafts.',
          )
        return {
          ...r,
          finished: true,
          verified: false,
          sourceRemoved: true,
          destinationObserved: true,
          scope: 'Visible name and type only. No persistent ID or server confirmation.',
          items: [
            {
              id: item.localId,
              idSource: 'temporary-card',
              name: j.name,
              type: j.type,
              archived: j.action === 'archive',
            },
          ],
        }
      }
      j.revision = r.after.revision
      job = j
      return { ...r, ...report(j) }
    },
  )
}
