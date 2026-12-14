import { useCallback, useEffect, useRef, useState } from "react";
import type { ConnectionState, Project, StudioClient, Video } from "../client.js";
import { connectionNotice, type Notify } from "./feedback.js";
import type { Route } from "./model.js";
import { useStudioShell } from "./use-shell-data.js";

export function useStudioProject(client: StudioClient, route: Route, notify: Notify) {
  const [revision, setRevision] = useState(0);
  const [commentsRevision, setCommentsRevision] = useState(0);
  const [{ project, openVideos }, setProject] = useState<{ project?: Project; openVideos: Video[] }>({
    openVideos: [],
  });
  const hasLoadedProject = useRef(false);
  const lastReadError = useRef<string>(undefined);
  const [projectReadError, setProjectReadError] = useState<string>();
  const retry = useCallback(() => {
    lastReadError.current = undefined;
    setRevision((value) => value + 1);
  }, []);
  const [connection, setConnection] = useState<ConnectionState>("connected");
  const lastConnection = useRef<ConnectionState>("connected");
  const video = openVideos.find(({ id }) => id === route.videoId);
  const shell = useStudioShell(
    client, video ? route : undefined, project, commentsRevision,
  );

  const { refreshShell } = shell;
  const refreshVideo = useCallback(() => {
    setRevision((value) => value + 1);
    refreshShell();
  }, [refreshShell]);
  const refreshDocument = useCallback((path: string) => {
    if (path.endsWith("/comments.json")) setCommentsRevision((value) => value + 1);
    else refreshVideo();
  }, [refreshVideo]);

  useEffect(() => {
    const controller = new AbortController();
    let initialChange = true;
    void client.watch(
      controller.signal,
      (event) => {
        if (controller.signal.aborted) return;
        if (event === "comments") setCommentsRevision((value) => value + 1);
        else {
          setRevision((value) => value + 1);
          if (!initialChange || event === "voice") refreshShell();
        }
        initialChange = false;
      },
      (state) => {
        if (controller.signal.aborted) return;
        if (state === "reconnecting") initialChange = false;
        const notice = connectionNotice(lastConnection.current, state);
        if (!notice) return;
        lastConnection.current = state;
        setConnection(state);
        notify("connection", notice);
      },
    );
    return () => controller.abort();
  }, [client, refreshShell, notify]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: File events and Retry trigger a fresh project read.
  useEffect(() => {
    const controller = new AbortController();
    void client.command("studio-project", {}, controller.signal).then(
      (project) => {
        if (controller.signal.aborted) return;
        setProject(({ openVideos }) => {
          const ids = new Set(project.videos.map(({ id }) => id));
          return {
            project,
            openVideos: [
              ...project.videos,
              ...openVideos.filter(({ id }) => !ids.has(id)),
            ],
          };
        });
        hasLoadedProject.current = true;
        lastReadError.current = undefined;
        setProjectReadError(undefined);
        notify("project");
      },
      (failure: unknown) => {
        if (controller.signal.aborted) return;
        const message = failure instanceof Error ? failure.message : "Could not read the project.";
        if (lastReadError.current === message) return;
        lastReadError.current = message;
        setProjectReadError(message);
        notify("project", {
          role: "alert",
          message,
          action: hasLoadedProject.current ? <button type="button" onClick={retry}>Retry</button> : undefined,
        });
      },
    );
    return () => controller.abort();
  }, [client, revision, notify, retry]);

  return { ...shell, project, video, revision, commentsRevision, connection, projectReadError, retry, refreshDocument, refreshVideo };
}
