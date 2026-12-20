import { randomUUID } from 'node:crypto'
import { z } from 'zod'

function check(ok, message) {
  if (!ok) throw Error(message)
}
const sameScope = (d, team) =>
  d?.view === 'Files' &&
  !!team &&
  d.team === team &&
  !d.search?.open &&
  !d.ambiguousEditor &&
  !d.nameEditor
const contents = (d, except) =>
  JSON.stringify(
    d.resources
      .filter((r) => r !== except)
      .map((r) => JSON.stringify([r.type, r.name, r.created]))
      .sort(),
  )
const review = (j) => ({
  resourceIds: [j.source.localId],
  name: j.source.name,
  type: j.source.type,
  parentId: j.parent.localId,
  parentName: j.parent.name,
  team: j.team,
  next: j.step,
  requiresConfirmation: j.step === 'submit',
  warning:
    'Moving changes the location for everyone in this team. A folder moves with all of its contents.',
  continueWith: { revision: j.revision, jobId: j.id, step: j.step },
})

export function registerMove({ tool, guard, act, sky, plain, reviewed }) {
  let pending
  tool(
    'move_resources',
    'Plan a single move between visible sibling cards in team Files. Requires two current dr1. references. Experimental. No input until continue_move. Never retries.',
    { resourceIds: z.array(plain).length(1), parentId: plain },
    ({ resourceIds: [id], parentId }) => {
      pending = undefined
      const last = reviewed(),
        d = last?.parsed?.dashboard
      check(
        sameScope(d, d?.team) && !d.menu && Date.now() - last.time <= 45000,
        'Inspect the current team Files list first',
      )
      const source = d.resources.find((r) => r.localId === id)
      const parent = d.resources.find((r) => r.localId === parentId)
      check(
        source &&
          ['file', 'folder'].includes(source.type) &&
          parent?.type === 'folder' &&
          source !== parent &&
          source.index !== parent.index,
        'Choose a distinct visible sibling folder and resource',
      )
      pending = {
        id: randomUUID(),
        revision: last.revision,
        step: 'menu',
        team: d.team,
        source,
        parent,
        others: contents(d, source),
      }
      return { prepared: true, applied: false, finished: false, ...review(pending) }
    },
  )
  tool(
    'continue_move',
    'Inspect the source menu, then the labeled folder submenu. Only submit can move the item. Confirm both IDs and both names. Source list changes alone never attest destination or cloud sync.',
    {
      revision: guard.revision,
      jobId: z.string().uuid(),
      step: z.enum(['menu', 'folders', 'submit']),
      confirmResourceId: plain.optional(),
      confirmParentId: plain.optional(),
      confirmName: z.string().min(1).max(2000).optional(),
      confirmParentName: z.string().min(1).max(2000).optional(),
    },
    async (a) => {
      const j = pending
      check(
        j && j.revision === a.revision && j.id === a.jobId && j.step === a.step,
        'Review the current move step',
      )
      if (j.step === 'submit')
        check(
          a.confirmResourceId === j.source.localId &&
            a.confirmParentId === j.parent.localId &&
            a.confirmName === j.source.name &&
            a.confirmParentName === j.parent.name,
          'Confirm the exact item and destination',
        )
      else
        check(
          [a.confirmResourceId, a.confirmParentId, a.confirmName, a.confirmParentName].every(
            (v) => v === undefined,
          ),
          'Review the folder menu before confirming',
        )
      pending = undefined
      const result = await act(a, (window, p) => {
        const d = p.dashboard
        check(sameScope(d, j.team), 'Team or view changed')
        const click = (index, options = {}) =>
          sky.click({ window, element_index: index, ...options })
        if (j.step === 'menu') {
          check(
            !d.menu &&
              d.resources.includes(j.source) &&
              d.resources.includes(j.parent) &&
              contents(d, j.source) === j.others,
            'Source or destination changed',
          )
          return click(j.source.index, { mouse_button: 'right' })
        }
        if (j.step === 'folders') {
          check(
            d.menu &&
              d.resourceMenu?.identity === j.menuId &&
              d.resourceMenu.commands.move?.identity === j.trigger,
            'Move command changed',
          )
          return click(d.resourceMenu.commands.move.index)
        }
        check(
          d.menu &&
            d.moveMenu?.identity === j.pickerId &&
            d.moveMenu.parent === j.menuId &&
            d.moveMenu.trigger === j.trigger &&
            d.moveMenu.options.includes(j.option),
          'Folder menu changed',
        )
        return click(j.option.index)
      })
      const d = result.after.dashboard
      const stop = (reason) => ({
        ...result,
        stopped: true,
        verified: false,
        reason,
        mayHaveApplied: a.step === 'submit',
        warning: 'Check the current view before any further input. Do not retry automatically.',
      })
      if (!sameScope(d, j.team)) return stop('Team or view changed')
      if (j.step === 'menu') {
        const trigger = d.resourceMenu?.commands.move
        if (!d.menu || !trigger) return stop('Move to is unavailable or disabled')
        Object.assign(j, {
          step: 'folders',
          menuId: d.resourceMenu.identity,
          trigger: trigger.identity,
        })
      } else if (j.step === 'folders') {
        const picker = d.moveMenu,
          matches = picker?.options.filter((o) => o.name === j.parent.name)
        if (
          !d.menu ||
          !picker ||
          picker.parent !== j.menuId ||
          picker.trigger !== j.trigger ||
          matches.length !== 1
        )
          return stop('No unique destination in the expected Move to submenu')
        Object.assign(j, { step: 'submit', pickerId: picker.identity, option: matches[0] })
      } else {
        if (
          d.menu ||
          contents(d) !== j.others ||
          !d.resources.some((r) => r.type === 'folder' && r.name === j.parent.name && r.localId)
        )
          return stop('Source list did not confirm removal')
        return {
          ...result,
          finished: true,
          verified: false,
          sourceRemoved: true,
          destinationObserved: false,
          mayHaveApplied: true,
          name: j.source.name,
          parentName: j.parent.name,
          warning:
            'The source row disappeared. Check the destination folder in Paper before proceeding.',
        }
      }
      j.revision = result.after.revision
      pending = j
      return { ...result, finished: false, ...review(j) }
    },
  )
}
