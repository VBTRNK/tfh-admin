"use client";

import { useEffect, useRef, useState } from "react";
import { RosterImportPanel } from "@/components/roster-import-panel";
import { SessionRosterPanel } from "@/components/session-roster-panel";
import type { ExistingRegistration } from "@/lib/roster/diff";
import type { DirectoryAlias, DirectoryPlayer } from "@/lib/roster/parser";

type Props = {
  sessionId: string;
  sessionDate: string;
  sessionStatus: "draft" | "confirmed" | "cancelled";
  sessionFeeCents: number;
  sessionCapacity: number;
  sessionCapacityProvisional: boolean;
  rosterVersion: number;
  sessionTimezone: string;
  todayInSessionTz: string;
  players: DirectoryPlayer[];
  aliases: DirectoryAlias[];
  registrations: ExistingRegistration[];
};

// Orders the session's two working panels: a draft leads with the paste box,
// a confirmed session with its roster and re-import as a disclosure after it
// (F5). Keyed children keep their state when the order flips on confirmation.
export function SessionWorkspace(props: Props) {
  const [notice, setNotice] = useState<string | null>(null);
  const [previewCount, setPreviewCount] = useState(0);
  const noticeRef = useRef<HTMLParagraphElement>(null);

  useEffect(() => {
    if (notice) {
      noticeRef.current?.focus();
      noticeRef.current?.scrollIntoView({ block: "nearest" });
    }
  }, [notice]);

  const importPanel = (
    <RosterImportPanel
      key="import"
      sessionId={props.sessionId}
      sessionDate={props.sessionDate}
      sessionStatus={props.sessionStatus}
      sessionFeeCents={props.sessionFeeCents}
      sessionCapacity={props.sessionCapacity}
      sessionCapacityProvisional={props.sessionCapacityProvisional}
      rosterVersion={props.rosterVersion}
      sessionTimezone={props.sessionTimezone}
      todayInSessionTz={props.todayInSessionTz}
      initialPlayers={props.players}
      initialAliases={props.aliases}
      existingRegistrations={props.registrations}
      onConfirmed={setNotice}
      onPreview={() => {
        setNotice(null);
        setPreviewCount((n) => n + 1);
      }}
    />
  );

  const rosterPanel = (
    <SessionRosterPanel
      key="roster"
      sessionId={props.sessionId}
      sessionStatus={props.sessionStatus}
      sessionFeeCents={props.sessionFeeCents}
      registrations={props.registrations}
      players={props.players}
      resetKey={previewCount}
      onCorrection={() => setNotice(null)}
    />
  );

  const panels =
    props.sessionStatus === "confirmed" ? [rosterPanel, importPanel] : [importPanel, rosterPanel];

  return (
    <>
      {notice ? (
        <p role="status" className="msg-success" tabIndex={-1} ref={noticeRef}>
          {notice}
        </p>
      ) : null}
      {panels}
    </>
  );
}
