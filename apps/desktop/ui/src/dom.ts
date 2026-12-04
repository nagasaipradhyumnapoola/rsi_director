/**
 * Builds elements from parts. Text is always set as text, never parsed as HTML: mission events and
 * summaries carry agents' own words, and markup there must never become live in this window.
 */
type Child = Node | string | number | null | undefined | false
type Props = {
  class?: string
  title?: string
  type?: string
  value?: string
  placeholder?: string
  disabled?: boolean
  checked?: boolean
  onclick?: (event: MouseEvent) => void
  onchange?: (event: Event) => void
  onsubmit?: (event: SubmitEvent) => void
}

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Props = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  const { onclick, onchange, onsubmit, ...rest } = props
  for (const [key, value] of Object.entries(rest)) {
    if (value === undefined) {
      continue
    }
    if (key === 'class') {
      node.className = String(value)
    } else if (typeof value === 'boolean') {
      ;(node as unknown as Record<string, boolean>)[key] = value
    } else {
      node.setAttribute(key, String(value))
    }
  }
  if (onclick) {
    node.addEventListener('click', onclick as EventListener)
  }
  if (onchange) {
    node.addEventListener('change', onchange)
  }
  if (onsubmit) {
    node.addEventListener('submit', onsubmit as EventListener)
  }
  for (const child of children) {
    if (child === null || child === undefined || child === false) {
      continue
    }
    node.append(child instanceof Node ? child : document.createTextNode(String(child)))
  }
  return node
}

/** Replaces everything inside `target` with `children`. */
export function mount(target: Element, ...children: Child[]): void {
  target.replaceChildren()
  for (const child of children) {
    if (child !== null && child !== undefined && child !== false) {
      target.append(child instanceof Node ? child : document.createTextNode(String(child)))
    }
  }
}

export const byId = (id: string): HTMLElement => {
  const found = document.getElementById(id)
  if (!found) {
    throw new Error(`The page has no #${id}.`)
  }
  return found
}
