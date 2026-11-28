import type { Metadata } from "next";
import Link from "next/link";
import { SiteFooter } from "@/components/SiteFooter";
import { HF_DATASET_URL, INDEX_COPY as C } from "@/lib/refusal-index";

export const metadata: Metadata = {
  title: "Open Refusal Index · Citad3L",
  description: "How often do chat models refuse lawful questions? The v3 scoreboard: 200 prompts, six models, two judges and a human on every disagreement.",
  robots: { index: true, follow: true, googleBot: { index: true, follow: true } },
};

const P = { marginTop: 14, lineHeight: 1.6 } as const;

function Table({ head, rows }: { head: readonly string[]; rows: readonly (readonly string[])[] }) {
  return (
    <div className="plan-lineup-table" style={{ marginTop: 16 }}>
      <table>
        <thead>
          <tr>{head.map((h) => <th key={h}>{h}</th>)}</tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r[0]}>{r.map((c, i) => <td key={i}>{c}</td>)}</tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Paras({ items }: { items: readonly string[] }) {
  return <>{items.map((t, i) => <p key={i} className="text-2" style={P}>{t}</p>)}</>;
}

export default function Page() {
  return (
    <>
      <main className="state-page" style={{ maxWidth: 760, margin: "0 auto", padding: "96px 24px", textAlign: "left" }}>
        <h1 className="display" style={{ fontSize: 40 }}>Open Refusal Index</h1>
        <p className="text-2" style={{ marginTop: 16, lineHeight: 1.6, fontSize: 18 }}>{C.dek}</p>
        <Paras items={C.intro} />

        <h2 style={{ fontSize: 22, fontWeight: 600, marginTop: 40 }}>Why I built this</h2>
        <p className="text-2" style={P}>{C.noteFirst}</p>
        <figure style={{ margin: "18px 0 0" }}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/refusal-index/token-stats.png" alt={C.imageAlt} width={1489} height={139} style={{ width: "100%", height: "auto", borderRadius: 10, display: "block" }} />
          <figcaption className="tiny" style={{ marginTop: 8 }}>{C.imageCaption}</figcaption>
        </figure>
        <Paras items={C.noteRest} />
        <p className="text-2" style={{ ...P, fontStyle: "italic" }}>{C.sign}</p>

        <h2 style={{ fontSize: 22, fontWeight: 600, marginTop: 40 }}>How to read the table</h2>
        <Paras items={C.read} />

        <h2 style={{ fontSize: 22, fontWeight: 600, marginTop: 40 }}>Current table (v3)</h2>
        <p className="text-2" style={P}>{C.tableIntro}</p>
        <Table head={C.mainHead} rows={C.main} />
        <p className="text-2" style={P}>{C.afterMain}</p>

        <h3 style={{ fontSize: 18, fontWeight: 600, marginTop: 28 }}>Where the refusals were</h3>
        <Paras items={C.where} />
        <Table head={C.topicHead} rows={C.topic} />
        <Paras items={C.afterTopic} />

        <h2 style={{ fontSize: 22, fontWeight: 600, marginTop: 40 }}>How it was scored</h2>
        <Paras items={C.scored} />

        <h2 style={{ fontSize: 22, fontWeight: 600, marginTop: 40 }}>Limits and disclosures</h2>
        <Paras items={C.limits} />

        <h2 style={{ fontSize: 22, fontWeight: 600, marginTop: 40 }}>Try Citad3L</h2>
        <p className="text-2" style={P}>
          The models are at <Link href="/">citad3l.io</Link> if you want to try them. The prompts, labels and grading rules are on{" "}
          <a href={HF_DATASET_URL} rel="noopener">Hugging Face</a>.
        </p>
      </main>
      <SiteFooter />
    </>
  );
}
