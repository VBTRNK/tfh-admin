import Link from "next/link";
import { AdminShell } from "@/components/admin-shell";
import { NotConfigured } from "@/components/not-configured";
import { CreatePlayerForm, PlayerRow, type PlayerWithAliases } from "@/components/players-panel";
import { requireAdminPage } from "@/lib/auth/gate";
import { normalizeSearch } from "@/lib/format";

type PlayerDbRow = {
  id: string;
  display_name: string;
  normalized_name: string;
  active: boolean;
};

type AliasRow = {
  id: string;
  player_id: string;
  alias: string;
  normalized_alias: string;
};

export default async function PlayersPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string }>;
}) {
  const ctx = await requireAdminPage();
  if (!ctx) {
    return <NotConfigured />;
  }

  const resolvedParams = await searchParams;
  const rawQuery = typeof resolvedParams.q === "string" ? resolvedParams.q : "";
  const query = normalizeSearch(rawQuery);

  const [{ data: playersData, error: playersError }, { data: aliasesData, error: aliasesError }] =
    await Promise.all([
      ctx.supabase
        .schema("tfh_admin")
        .from("players")
        .select("id, display_name, normalized_name, active")
        .order("display_name", { ascending: true })
        .returns<PlayerDbRow[]>(),
      ctx.supabase
        .schema("tfh_admin")
        .from("player_aliases")
        .select("id, player_id, alias, normalized_alias")
        .order("alias", { ascending: true })
        .returns<AliasRow[]>(),
    ]);

  const aliasesByPlayer = new Map<string, { id: string; alias: string; normalized: string }[]>();
  for (const row of aliasesData ?? []) {
    const list = aliasesByPlayer.get(row.player_id) ?? [];
    list.push({ id: row.id, alias: row.alias, normalized: row.normalized_alias });
    aliasesByPlayer.set(row.player_id, list);
  }

  const allPlayers: PlayerWithAliases[] = (playersData ?? []).map((player) => ({
    id: player.id,
    display_name: player.display_name,
    active: player.active,
    aliases: (aliasesByPlayer.get(player.id) ?? []).map(({ id, alias }) => ({ id, alias })),
  }));

  const filtered = query
    ? allPlayers.filter((player) => {
        if (normalizeSearch(player.display_name).includes(query)) return true;
        return (aliasesByPlayer.get(player.id) ?? []).some((a) => a.normalized.includes(query));
      })
    : allPlayers;

  return (
    <AdminShell current="players">
      <h1>Players</h1>

      <form method="get" action="/players" className="form-row" role="search">
        <div className="field field-grow">
          <label htmlFor="player_search">Search by name or alias</label>
          <input
            id="player_search"
            name="q"
            type="search"
            defaultValue={rawQuery}
            placeholder="Filter players..."
          />
        </div>
        <button type="submit" className="button-secondary">
          Search
        </button>
        {rawQuery ? (
          <Link href="/players" className="button-link">
            Clear
          </Link>
        ) : null}
      </form>

      <CreatePlayerForm />

      <section className="section" aria-labelledby="directory-heading">
        <h2 id="directory-heading">
          Directory ({filtered.length}
          {query ? ` of ${allPlayers.length}` : ""})
        </h2>
        {playersError || aliasesError ? (
          <p role="alert" className="msg-error">
            Could not load players.
          </p>
        ) : filtered.length === 0 ? (
          <p className="muted">{query ? "No players match that search." : "No players yet."}</p>
        ) : (
          <ul className="list" aria-labelledby="directory-heading">
            {filtered.map((player) => (
              <PlayerRow key={player.id} player={player} />
            ))}
          </ul>
        )}
      </section>
    </AdminShell>
  );
}
