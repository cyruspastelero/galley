import { useState } from "react";
import type { usePage } from "./Publish";
import type { useProof } from "./proof";
import { jobFor, useJobs, type Job } from "./replacing";
import type { Views } from "./useViews";
import type { useWorkspace } from "./workspace";

interface Desk {
  session: ReturnType<typeof useProof>;
  page: ReturnType<typeof usePage>;
  views: Views;
  workspace: ReturnType<typeof useWorkspace>;
  isOpen: boolean;
  show: () => void;
}

/** Replacing pages, for the open doc and for docs that the reader has left meanwhile. */
export function useReplace({ session: { doc, proof }, page, views, workspace, isOpen, show }: Desk) {
  const jobs = useJobs();
  const [chosen, choose] = useState<Job>();
  function reopen(job: Job) {
    choose(job);
    show();
  }
  function start() {
    if (!doc) return;
    const finished = () => {
      page.reload();
      void workspace.refresh();
    };
    reopen(jobFor(doc.path, doc.title, { save: () => proof.savedDocument(), finished }));
  }
  const isLocal = !!views.mirror && views.place === "mine";
  return {
    jobs,
    job: isOpen ? chosen : undefined,
    /** Only for a doc whose page Galley may touch. */
    start: page.info?.page && !isLocal ? start : undefined,
    reopen,
    connect: () => {
      const job = chosen;
      if (job) views.connectThen(() => {
        void job.load();
        reopen(job);
      });
    },
    titleOf: (path: string) => workspace.docs.find((one) => one.path === path)?.title ?? path,
  };
}
