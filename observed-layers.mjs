// A parent edge comes from Paper's own "select parent" command and its name editor.
// Flat row order alone never proves a relationship.
const signature = (p) => JSON.stringify([p.file, p.page, p.layers.map((l) => [l.name, l.type])])
const sameRows = (a, b) =>
  signature(a) === signature(b) && a.layers.every((l, i) => l.index === b.layers[i].index)
export function visibleTree() {
  let trace,
    base,
    edges = []
  function reset() {
    trace = base = undefined
    edges = []
  }
  function observe(name, args, before, after, check) {
    const step = trace
    trace = undefined
    if (!after || after.file !== before?.file || after.page !== before?.page) {
      reset()
      return
    }
    if (name === 'cancel_field' && check?.matched && step?.stage !== 'check') {
      // A verified name editor replaces only its own UIA row. Carry earlier
      // observations over that reindexing, never over changes to sibling rows.
      const child = Number(check.reference.nodeId.split('.')[2])
      if (
        base &&
        signature(base) === signature(after) &&
        base.layers.every((l, i) => i === child || l.index === after.layers[i].index)
      )
        base = after
      if (child > 0 && after.node && after.layers[child]?.name === check.reference.name)
        trace = {
          child,
          stage: 'clicked',
          childProps: after.props,
          childKind: after.node.kind,
          revision: after.revision,
        }
      return
    }
    if (name === 'select_layer') {
      const child = after.layers.findIndex((l) => l.index === args.index && l.name === args.name)
      if (child > 0 && after.node && !after.fields.name && sameRows(before, after))
        trace = {
          child,
          stage: 'clicked',
          childProps: after.props,
          childKind: after.node.kind,
          revision: after.revision,
        }
      return
    }
    if (
      [
        'write_html',
        'write_jsx',
        'write_jsx_component',
        'continue_insert',
        'update_styles',
        'continue_styles',
        'update_props',
        'continue_props',
        'reset_overrides',
        'create_component_from_layer',
        'place_instance',
        'reorder_layer',
        'set_text_content',
        'continue_text_content',
        'layout_control',
        'move_nodes',
        'continue_layers',
        'continue_artboard',
        'duplicate_nodes',
        'commit_field',
        'undo',
        'rename_nodes',
        'set_tokens',
        'create_artboard',
        'create_text',
        'update_pages',
      ].includes(name)
    )
      return reset()
    if (!step || args.revision !== step.revision) return
    if (
      name === 'begin_text' &&
      step.stage === 'clicked' &&
      sameRows(before, after) &&
      step.childKind === 'text' &&
      after.node?.kind === 'text' &&
      after.node?.textInEditor != null &&
      typeof after.selectedText === 'string' &&
      (after.node.textInEditor === after.selectedText ||
        (after.node.textInEditor.length > 0 &&
          after.node.textInEditor === after.selectedText.replace(/ +$/, '')))
    ) {
      trace = { ...step, stage: 'reading', body: after.selectedText, revision: after.revision }
      return
    }
    if (
      name === 'end_text' &&
      step.stage === 'reading' &&
      sameRows(before, after) &&
      after.node?.kind === 'text' &&
      after.node.textInEditor == null &&
      (after.text.includes(step.body) || after.text.includes(step.body.replace(/ +$/, '')))
    ) {
      trace = { ...step, stage: 'clicked', childProps: after.props, revision: after.revision }
      return
    }
    if (
      name === 'select_parent' &&
      step.stage === 'clicked' &&
      sameRows(before, after) &&
      after.node &&
      !after.fields.name &&
      after.node.textInEditor == null
    ) {
      trace = { ...step, stage: 'parent', revision: after.revision }
    } else if (name === 'begin_rename' && step.stage === 'parent' && after.fields.name) {
      const parent = after.editingLayerOffset
      if (
        !Number.isInteger(parent) ||
        parent < 0 ||
        parent >= step.child ||
        before.layers[parent].type === 'text' ||
        before.layers[parent].name !== after.fields.name.value ||
        before.layers.length !== after.layers.length + 1
      )
        return
      const others = before.layers.filter((_, i) => i !== parent)
      if (!sameRows({ ...before, layers: others }, after)) return
      trace = { ...step, stage: 'check', parent, before, revision: after.revision }
    } else if (
      name === 'cancel_field' &&
      step.stage === 'check' &&
      !after.fields.name &&
      signature(step.before) === signature(after) &&
      step.before.layers.every((l, i) => i === step.parent || l.index === after.layers[i].index)
    ) {
      if (base && !sameRows(base, step.before)) edges = []
      base = after
      edges = edges.filter((e) => e.child !== step.child)
      edges.push({
        parent: step.parent,
        child: step.child,
        observedAt: Date.now(),
        parentProps: after.props,
        childProps: step.childProps,
        childKind: step.childKind,
        parentInstance: after.components?.instance,
        body: step.body,
      })
      if (check?.matched && step.parent > 0 && after.node)
        trace = {
          child: step.parent,
          stage: 'clicked',
          childProps: after.props,
          childKind: after.node.kind,
          revision: after.revision,
        }
    }
  }
  function relations(p) {
    if (!base || !sameRows(base, p)) {
      if (!p.fields.name) {
        base = undefined
        edges = []
      }
      return []
    }
    edges = edges
      .filter((e) => Date.now() - e.observedAt <= 120000)
      .sort((a, b) => a.child - b.child)
    return edges.map((e) => ({
      parent: p.layers[e.parent],
      child: p.layers[e.child],
      observedAt: e.observedAt,
    }))
  }
  function subtree(p, target) {
    const links = relations(p)
    const root = p.layers.find((row) => row.index === target.index && row.name === target.name)
    if (!root || !links.some((e) => e.parent.index === root.index || e.child.index === root.index))
      throw Error(
        'No recent confirmed relations for this row. Inspect the child and its parent again.',
      )
    function visit(row) {
      const local = p.layers.indexOf(row)
      const samples = edges.filter((e) => e.child === local || e.parent === local)
      const props = samples.map((e) => (e.child === local ? e.childProps : e.parentProps))
      if (!props[0] || props.some((v) => JSON.stringify(v) !== JSON.stringify(props[0])))
        throw Error('Conflicting inspector observations. Inspect the affected layers again.')
      const asChild = samples.find((e) => e.child === local)
      const parents = samples.filter((e) => e.parent === local)
      if (
        parents.some(
          (e) =>
            e.parentInstance?.name !== parents[0].parentInstance?.name ||
            !!e.parentInstance?.reset !== !!parents[0].parentInstance?.reset,
        )
      )
        throw Error('Instance changed during inspection')
      return {
        row: asChild?.childKind === 'text' ? { ...row, type: 'text' } : row,
        props: props[0],
        instance: parents[0]?.parentInstance,
        text: asChild?.body,
        children: links.filter((e) => e.parent.index === row.index).map((e) => visit(e.child)),
      }
    }
    return visit(root)
  }
  // These pairs have completed the same child -> Escape -> parent
  // name-editor check inside a reviewed duplication or insertion job.
  function rememberCopies(p, rows) {
    reset()
    base = p
    for (const [child, row] of rows.entries()) {
      const parent = rows.indexOf(row.parent)
      if (
        !row.parentCheckedAt ||
        parent < 0 ||
        parent >= child ||
        row.observation?.index !== p.layers[child]?.index ||
        row.parent.observation?.index !== p.layers[parent]?.index
      )
        continue
      edges.push({
        parent,
        child,
        observedAt: row.parentCheckedAt,
        parentProps: row.parent.observation.props,
        parentInstance: row.parent.observation.instanceDetails,
        childProps: row.observation.props,
        childKind: row.observation.kind,
        body: row.observation.text,
      })
    }
  }
  return { observe, relations, reset, subtree, rememberCopies }
}
