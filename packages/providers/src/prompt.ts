import type { DispatchRequest } from '@director/core'

/** The instructions every coding agent gets for a task, whatever CLI runs it. */
export function buildPrompt(request: DispatchRequest): string {
  const scope =
    request.writeScope.length > 0
      ? `Change only these paths: ${request.writeScope.join(', ')}.`
      : 'You may change any file in the repository.'
  const parts = [
    `You are working on one task of a larger goal, in a checkout made for this task alone.`,
    '',
    `Goal: ${request.goal}`,
    `Task: ${request.title}`,
    '',
    request.spec,
    '',
    scope,
    'Leave your changes in the working tree. Do not commit, push, change branches, or edit git ' +
      'configuration: Director records your work when you finish.',
    'Finish with a short summary of what you changed, what you checked, and anything left unresolved.'
  ]
  if (request.contextPack) {
    parts.push('', 'Context from earlier work on this project:', request.contextPack.text)
  }
  return parts.join('\n')
}
