<script lang="ts">
  import { StatusBadge, Button, Icon, EmptyState } from "@socio/ui";
  import { serviceDisplayName, formatDateShort, formatRupiah } from "$lib/format";

  let { data } = $props();

  type Row = NonNullable<(typeof data)["rows"]>[number];

  // Halaman baca-saja (tanpa action), jadi `data.rows` dipakai langsung.
  const rows = $derived(data.rows);

  const dtfmt = $derived(
    new Intl.DateTimeFormat("id-ID", { dateStyle: "medium", timeStyle: "short" }),
  );

  /** `null` = provider tidak mengembalikan field itu (bukan nol). */
  function num(n: number | null | undefined): string {
    if (n === null || n === undefined) return "—";
    return Number.isFinite(n) ? n.toLocaleString("id-ID") : "—";
  }

  function when(d: Date | string | null | undefined): string {
    if (!d) return "—";
    const date = typeof d === "string" ? new Date(d) : d;
    return Number.isNaN(date.getTime()) ? String(d) : formatDateShort(date);
  }

  /** `expiry` provider = string bebas (bisa d/m/Y) — jangan dipaksa Date. */
  function expiry(s: string | null): string {
    if (!s) return "Belum ada";
    const d = new Date(s);
    return Number.isNaN(d.getTime()) ? s : dtfmt.format(d);
  }

  function subNote(r: Row): string {
    const s = r.sub;
    if (s.state === "notsent") return "Belum dikirim ke provider.";
    if (s.state === "nokey") return "Kredensial provider tidak tersedia — hubungi admin.";
    if (s.state === "missing") return "Order tidak ditemukan di provider.";
    if (s.state === "error")
      return s.message ? `Gagal cek provider: ${s.message}` : "Gagal cek provider.";
    return "";
  }

  // Langganan yang provider konfirmasi aktif tetapi belum ada posting sama
  // sekali setelah sehari. Langganan baru normal 0 posting — jangan beri
  // peringatan palsu.
  const STALE_MS = 24 * 60 * 60 * 1000;
  const staleNoPosts = (r: Row) => {
    if (r.sub.state !== "ok") return false;
    if ((r.sub.posts ?? 0) + (r.sub.oldPosts ?? 0) > 0) return false;
    const created = r.createdAt ? new Date(r.createdAt).getTime() : NaN;
    return Number.isFinite(created) && Date.now() - created > STALE_MS;
  };
</script>

<svelte:head>
  <title>Langganan — socio.id</title>
  <meta
    name="description"
    content="Pantau langganan otomatis socio.id: status provider, masa aktif, dan posting."
  />
</svelte:head>

<section class="space-y-3 lg:space-y-5">
  <div>
    <h1 class="text-lg font-extrabold tracking-tight text-ink-900 lg:text-2xl">Langganan</h1>
    <p class="mt-0.5 max-w-prose text-[12.5px] leading-snug text-ink-500">
      Langganan otomatis berjalan terus di provider. Halaman ini menampilkan status asli dari
      provider — bukan status pesanan biasa.
    </p>
  </div>

  <p class="rounded-lg bg-surface-2 px-3 py-2 text-[11px] text-ink-400">
    Halaman ini hanya membaca data. Status provider tidak mengubah status pesanan.
  </p>

  {#if rows.length === 0}
    <EmptyState
      title="Belum ada langganan"
      description="Langganan muncul di sini setelah kamu memesan layanan tipe Subscriptions."
    >
      <Button href="/pesan" variant="primary" size="sm">
        <Icon name="grid" size={14} /> Buat pesanan
      </Button>
    </EmptyState>
  {:else}
    <p class="text-xs font-semibold text-ink-400">
      {rows.length.toLocaleString("id-ID")} langganan
    </p>

    <div class="space-y-3">
      {#each rows as r (r.id)}
        <article class="rounded-xl bg-surface-1 p-3 ring-1 ring-line/40">
          <div class="flex items-start justify-between gap-3">
            <div class="min-w-0">
              <p class="truncate text-sm font-semibold">{serviceDisplayName(r.serviceName)}</p>
              <p class="mt-0.5 truncate text-[11px] text-ink-400">
                Target:
                <span class="font-medium text-ink-300">{r.data || "—"}</span>
              </p>
            </div>
            <div class="flex shrink-0 flex-col items-end gap-1">
              <StatusBadge status={r.status} />
              <span class="text-[10.5px] font-bold tabular-nums text-ink-400">#{r.id}</span>
            </div>
          </div>

          <dl class="mt-3 grid grid-cols-2 gap-x-3 gap-y-2 text-[11px]">
            <div>
              <dt class="text-ink-400">ID provider</dt>
              <dd class="font-mono tabular-nums">{r.providerOrderId || "—"}</dd>
            </div>
            <div>
              <dt class="text-ink-400">Status provider</dt>
              <dd class="font-medium">{r.sub.providerStatus ?? "Belum diketahui"}</dd>
            </div>
            <div>
              <dt class="text-ink-400">Posts</dt>
              <dd class="tabular-nums">{num(r.sub.posts)}</dd>
            </div>
            <div>
              <dt class="text-ink-400">Posts lama</dt>
              <dd class="tabular-nums">{num(r.sub.oldPosts)}</dd>
            </div>
            <div>
              <dt class="text-ink-400">Masa aktif</dt>
              <dd>{expiry(r.sub.expiry)}</dd>
            </div>
            <div>
              <dt class="text-ink-400">Dibayar</dt>
              <dd class="tabular-nums">{formatRupiah(Number(r.price ?? 0))}</dd>
            </div>
            <div>
              <dt class="text-ink-400">Dipesan</dt>
              <dd>{when(r.createdAt)}</dd>
            </div>
            <div>
              <dt class="text-ink-400">Order turunan</dt>
              <dd class="tabular-nums">
                {r.sub.childOrders.length + r.sub.oldChildOrders.length || "Belum ada"}
              </dd>
            </div>
          </dl>

          {#if r.sub.childOrders.length || r.sub.oldChildOrders.length}
            <p class="mt-2 break-all font-mono text-[10.5px] text-ink-400">
              {[...r.sub.childOrders, ...r.sub.oldChildOrders].join(", ")}
            </p>
          {/if}

          {#if subNote(r)}
            <p
              class="mt-2 rounded bg-status-partial-soft px-2 py-1 text-[11px] text-status-partial"
            >
              {subNote(r)}
            </p>
          {/if}

          {#if staleNoPosts(r)}
            <p
              class="mt-2 rounded bg-status-partial-soft px-2 py-1 text-[11px] text-status-partial"
            >
              Provider aktif, tetapi belum ada posting sejak lebih dari 24 jam. Hubungi admin jika
              berlanjut.
            </p>
          {/if}
        </article>
      {/each}
    </div>

    <Button href="/pesanan" variant="ghost" size="sm">
      <Icon name="receipt" size={14} /> Kembali ke pesanan
    </Button>
  {/if}
</section>
