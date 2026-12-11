/** Activity detail text per action, copied from the reference server. */
export function activityDetail(action: string, frame: Record<string, unknown>): string {
  const titleOf = (raw: unknown): string => {
    if (raw === null || typeof raw !== "object") return "";
    const title = (raw as Record<string, unknown>).title;
    return typeof title === "string" ? title : "";
  };
  switch (action) {
    case "setTrack": {
      const title = titleOf(frame.track);
      return title !== "" ? `Changed the song to "${title}"` : action;
    }
    case "queueAdd": {
      const tracks = frame.tracks;
      if (Array.isArray(tracks) && tracks.length > 0) {
        const title = titleOf(tracks[0]);
        if (title !== "") {
          return tracks.length === 1
            ? `Added "${title}" to the queue`
            : `Added "${title}" and ${tracks.length - 1} more to the queue`;
        }
      }
      return action;
    }
    case "setQueue": {
      return Array.isArray(frame.queue)
        ? `Replaced the queue with ${frame.queue.length} tracks`
        : action;
    }
    case "queueRemove":
      return "Removed a track from the queue";
    case "queueClear":
      return "Cleared upcoming tracks";
    case "queueMove":
      return "Reordered the upcoming queue";
    case "next":
      return "Skipped to the next song";
    case "previous":
      return "Went back to the previous song";
    case "play":
      return "Started playback";
    case "pause":
      return "Paused playback";
    case "seek":
      return "Changed the playback position";
    case "kick":
      return "Removed a listener from the party";
    case "setMaxMembers":
      return "Changed the party size";
    case "setAutoplay":
      return "Changed AutoPlay";
    default:
      return action;
  }
}
