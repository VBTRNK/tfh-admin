"use client";

import { useActionState } from "react";
import type { ActionState } from "@/app/actions/auth";
import {
  addAliasAction,
  createPlayerAction,
  removeAliasAction,
  renamePlayerAction,
} from "@/app/actions/players";

const INITIAL: ActionState = {};

export type PlayerWithAliases = {
  id: string;
  display_name: string;
  active: boolean;
  aliases: { id: string; alias: string }[];
};

export function CreatePlayerForm() {
  const [state, action, pending] = useActionState(createPlayerAction, INITIAL);

  return (
    <form action={action} className="form-stack">
      <div className="form-row">
        <div className="field field-grow">
          <label htmlFor="new_player_name">New player</label>
          <input
            id="new_player_name"
            name="display_name"
            type="text"
            maxLength={120}
            required
            disabled={pending}
          />
        </div>
        <button type="submit" className="button-secondary" disabled={pending}>
          {pending ? "Adding..." : "Add player"}
        </button>
      </div>
      {state.error ? (
        <p role="alert" className="msg-error">
          {state.error}
        </p>
      ) : null}
      {state.success ? (
        <p role="status" className="msg-success">
          {state.success}
        </p>
      ) : null}
    </form>
  );
}

function AliasItem({ alias }: { alias: { id: string; alias: string } }) {
  const [state, action, pending] = useActionState(removeAliasAction, INITIAL);

  return (
    <li className="alias-chip">
      <span>{alias.alias}</span>
      <form action={action} className="inline-form">
        <input type="hidden" name="alias_id" value={alias.id} />
        <button
          type="submit"
          className="button-link"
          disabled={pending}
          aria-label={`Remove alias ${alias.alias}`}
        >
          {pending ? "..." : "Remove"}
        </button>
      </form>
      {state.error ? (
        <span role="alert" className="msg-error">
          {state.error}
        </span>
      ) : null}
    </li>
  );
}

// One compact row per player; rename and alias editing open inline (F7).
export function PlayerRow({ player }: { player: PlayerWithAliases }) {
  const [renameState, renameAction, renamePending] = useActionState(renamePlayerAction, INITIAL);
  const [aliasState, aliasAction, aliasPending] = useActionState(addAliasAction, INITIAL);

  return (
    <li className="row player-row">
      <details>
        <summary>
          <h3>{player.display_name}</h3>
          {player.aliases.length > 0 ? (
            <span className="row-meta">
              {" "}
              · {player.aliases.map((alias) => alias.alias).join(", ")}
            </span>
          ) : null}
          {player.active ? null : <span className="marker"> Inactive</span>}
        </summary>

        <div className="row-editor">
          <form action={renameAction} className="form-row">
            <input type="hidden" name="player_id" value={player.id} />
            <div className="field field-grow">
              <label htmlFor={`rename-${player.id}`}>Rename player</label>
              <input
                key={player.display_name}
                id={`rename-${player.id}`}
                name="display_name"
                type="text"
                defaultValue={player.display_name}
                maxLength={120}
                required
                disabled={renamePending}
              />
            </div>
            <button type="submit" className="button-secondary" disabled={renamePending}>
              {renamePending ? "Saving..." : "Rename"}
            </button>
          </form>
          {renameState.error ? (
            <p role="alert" className="msg-error">
              {renameState.error}
            </p>
          ) : null}
          {renameState.success ? (
            <p role="status" className="msg-success">
              {renameState.success}
            </p>
          ) : null}

          <div className="stack">
            <p className="field-label">Aliases</p>
            {player.aliases.length > 0 ? (
              <ul className="alias-list">
                {player.aliases.map((alias) => (
                  <AliasItem key={alias.id} alias={alias} />
                ))}
              </ul>
            ) : (
              <p className="muted">No aliases yet.</p>
            )}

            <form action={aliasAction} className="form-row">
              <input type="hidden" name="player_id" value={player.id} />
              <div className="field field-grow">
                <label htmlFor={`alias-${player.id}`}>Add alias</label>
                <input
                  id={`alias-${player.id}`}
                  name="alias"
                  type="text"
                  maxLength={120}
                  required
                  disabled={aliasPending}
                />
              </div>
              <button type="submit" className="button-secondary" disabled={aliasPending}>
                {aliasPending ? "Adding..." : "Add alias"}
              </button>
            </form>
            {aliasState.error ? (
              <p role="alert" className="msg-error">
                {aliasState.error}
              </p>
            ) : null}
            {aliasState.success ? (
              <p role="status" className="msg-success">
                {aliasState.success}
              </p>
            ) : null}
          </div>
        </div>
      </details>
    </li>
  );
}
