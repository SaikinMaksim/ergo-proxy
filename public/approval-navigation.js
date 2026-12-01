// Display requests from processes this tab owns. Persisted transcripts can also
// contain an interrupted turn whose IDs no longer refer to live requests.
export function pendingApprovals(sessions, currentSessionId, projectId, isRunning) {
  const local = [], sameProject = [], elsewhere = [];
  for (const session of sessions) {
    if (!isRunning(session.id)) continue;
    const turn = session.messages.at(-1);
    if (!turn?.inProgress) continue;
    const group = session.id === currentSessionId ? local :
      (session.projectId || 'default') === projectId ? sameProject : elsewhere;
    for (const request of turn.permissions || []) {
      if (request.state === 'pending') group.push({session, request});
    }
  }
  return [...local, ...sameProject, ...elsewhere];
}
