import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  cuttingList,
  type Project,
  parseProject,
  printRational,
  rational,
  serializeProject,
  validateProjectSemantics,
} from "../../core/src/index.ts";
import exporter, { importFcpxml } from "../src/index.ts";

function load(path: string) {
  const parsed = parseProject(readFileSync(path, "utf8"));
  if (!parsed.ok) throw new Error(`Invalid fixture ${path}`);
  return parsed.project;
}
const fixtures = ["fixtures/projects", "fixtures/regressions", "examples"].flatMap((dir) =>
  readdirSync(dir)
    .filter((n) => n.endsWith(".zcut.json"))
    .map((n) => join(dir, n)),
);
const profile = "fcp-11-fcpxml-1.13";
async function generate(p: Project, dir: string, index = 0) {
  return (
    await exporter.generate(p, p.timelines[index], profile, new Map(p.media.map((m) => [m.id, resolve(dir, m.path)])))
  ).data.toString();
}
describe("FCPXML import", () => {
  for (const path of fixtures)
    it(`round trips every cut and XML structure in ${path}`, async () => {
      const baseProject = load(path),
        dir = dirname(path);
      for (const [index, timeline] of baseProject.timelines.entries()) {
        const original = await generate(baseProject, dir, index);
        const standalone = importFcpxml(original, { projectDir: dir }).project;
        expect(parseProject(serializeProject(standalone)).ok).toBe(true);
        const standaloneXml = await generate(standalone, dir);
        const captions = (xml: string) =>
          [...xml.matchAll(/<caption ([^>]+)>[\s\S]*?<text-style ref="[^"]+">([\s\S]*?)<\/text-style>/g)]
            .map((m) => [m[1], m[2]])
            .sort();
        expect(captions(standaloneXml)).toEqual(captions(original));
        expect(await exporter.readBack(standaloneXml, standalone.timelines[0])).toEqual(
          await exporter.readBack(original, timeline),
        );
        const { project, lossReport } = importFcpxml(original, {
          baseProject,
          projectDir: dir,
          timelineId: timeline.id,
        });
        expect(lossReport.items.filter((i) => i.status === "unsupported")).toEqual([]);
        expect(cuttingList(project, project.timelines[index], profile)).toEqual(
          cuttingList(baseProject, timeline, profile),
        );
        expect(await generate(project, dir, index)).toBe(original);
        expect(parseProject(serializeProject(project)).ok).toBe(true);
        expect(project.transcripts).toEqual(baseProject.transcripts);
      }
    });
  const document = (
    body: string,
    version = "1.12",
    frame = "1/25s",
    tc = "NDF",
  ) => `<fcpxml version='${version}'><resources>
 <format id="f" width="1920" height="1080" frameDuration="${frame}"/>
 <asset id="m" name="take.mov" start="10s" duration="80s" format="f" hasVideo="1" hasAudio="1"><media-rep kind="original-media" src="file:///edits/take.mov"/></asset>
 </resources><project name="External"><sequence tcStart="0s" tcFormat="${tc}" format="f"><spine>${body}</spine></sequence></project></fcpxml>`;
  const first = '<asset-clip ref="m" start="13s" duration="2s" audioStart="12s" audioDuration="3s" offset="1s"/>';
  for (const [rate, frame] of [
    ["24000/1001", "1001/24000s"],
    ["24", "1/24s"],
    ["25", "1/25s"],
    ["30000/1001", "1001/30000s"],
    ["30", "1/30s"],
    ["50", "1/50s"],
    ["60000/1001", "1001/60000s"],
    ["60", "1/60s"],
  ]) {
    it(`reads exact ${rate} frame grid without a base`, () => {
      const ntsc = rate === "30000/1001" || rate === "60000/1001";
      const xml = document(`<asset-clip ref="m" start="10s" duration="${frame}"/>`, "1.11", frame, ntsc ? "DF" : "NDF")
        .replace('start="10s" duration="80s"', 'start="0s" duration="80s"')
        .replace('ref="m" start="10s"', 'ref="m" start="0s"');
      const { project } = importFcpxml(xml);
      expect(printRational(project.timelines[0].edit_rate)).toBe(rate);
      expect(project.timelines[0].drop_frame).toBe(ntsc);
      expect(validateProjectSemantics(project).filter((i) => i.severity === "error")).toEqual([]);
      expect(parseProject(serializeProject(project)).ok).toBe(true);
    });
  }
  it("merges trims, deletions and J cuts without metadata", () => {
    const second = '<asset-clip ref="m" start="40s" duration="4s" offset="4s"/>';
    const baseProject = importFcpxml(document(first + second)).project;
    baseProject.media[0].fingerprint.value = "a".repeat(64);
    const { project, lossReport } = importFcpxml(
      document(
        first.replace('start="13s" duration="2s"', 'start="14s" duration="1s"').replace('offset="1s"', 'offset="2s"'),
      ),
      { baseProject },
    );
    const [v, a] = project.timelines[0].tracks;
    expect(v.clips).toHaveLength(1);
    expect(v.clips[0]).toMatchObject({
      id: baseProject.timelines[0].tracks[0].clips[0].id,
      source_start: rational(4n),
      timeline_start: rational(2n),
    });
    expect(a.clips[0]).toMatchObject({
      occurrence_id: v.clips[0].occurrence_id,
      timeline_start: rational(0n),
      source_start: rational(2n),
      duration: rational(3n),
    });
    expect(project.media[0].fingerprint.value).toBe("a".repeat(64));
    expect(lossReport.items.map((i) => i.entity_id)).toContain(baseProject.timelines[0].tracks[0].clips[1].id);
  });
  it("keeps approved source words after NLE caption edits and metadata stripping", async () => {
    const dir = "fixtures/projects",
      baseProject = load(join(dir, "std-25.zcut.json"));
    const transcript = baseProject.transcripts.find((t) => t.cues.some((c) => c.id === "cue_en_02"));
    const cue = transcript.cues.find((c) => c.id === "cue_en_02");
    cue.state = "approved";
    transcript.tokens.find((t) => t.id === cue.first_token).state = "approved";
    const xml = (await generate(baseProject, dir))
      .replace(/<metadata>[\s\S]*?<\/metadata>/g, "")
      .replace(/<note>zsir-cut[^<]*<\/note>/g, "")
      .replace(/(<text-style ref="ts1">)[^<]+/, "$1外部改字");
    const { project } = importFcpxml(xml, { baseProject, projectDir: dir });
    expect(project.transcripts).toEqual(baseProject.transcripts);
    expect(project.timelines[0].tracks.flatMap((t) => (t.kind === "subtitle" ? t.overrides : []))).toContainEqual(
      expect.objectContaining({ cue_id: "cue_en_02", occurrence_id: "occ_1", text: "外部改字" }),
    );
    expect(await generate(project, dir)).toContain("外部改字");
  });
  it("reports every unmapped subtree and attribute", () => {
    const xml = document(
      first.replace("/>", ' custom="x"><filter-video ref="fx"/><filter-audio ref="eq"/></asset-clip>') +
        '<ref-clip ref="compound" duration="1s"/>',
      "1.13",
    );
    const { lossReport } = importFcpxml(xml);
    const losses = lossReport.items
      .filter((i) => i.status === "unsupported")
      .map((i) => i.consequence)
      .join(" ");
    for (const value of ["custom", "filter-video", "filter-audio", "ref-clip"]) expect(losses).toContain(value);
  });
  it("resolves relocated same-name assets using the source range", () => {
    const xml = document(first);
    const baseProject = importFcpxml(xml).project;
    const other = {
      ...baseProject.media[0],
      id: "med_other",
      path: "other/take.mov",
      original_path: "/other/take.mov",
    };
    baseProject.media.push(other);
    const video = baseProject.timelines[0].tracks.find((t) => t.kind === "video");
    video.clips.push({
      ...video.clips[0],
      id: "clp_other",
      occurrence_id: "occ_other",
      media_id: other.id,
      source_start: rational(42n),
      timeline_start: rational(8n),
    });
    const { project } = importFcpxml(xml.replace("/edits/take.mov", "/relocated/take.mov"), { baseProject });
    expect(project.media).toHaveLength(2);
    expect(project.timelines[0].tracks[0].clips[0].id).toBe(video.clips[0].id);
  });
  it("gives stable IDs priority when repeated source intervals are indistinguishable", async () => {
    const baseProject = importFcpxml(document(first + first.replace('offset="1s"', 'offset="8s"'))).project;
    const xml = await generate(baseProject, ".");
    const result = importFcpxml(xml, { baseProject });
    expect(result.lossReport.items).toEqual([]);
    expect(cuttingList(result.project, result.project.timelines[0], profile)).toEqual(
      cuttingList(baseProject, baseProject.timelines[0], profile),
    );
  });
  it("keeps mixed caption text, escaped entities and CDATA in order", () => {
    const caption =
      '<caption lane="1" offset="13s" duration="1s"><text> A &amp; <text-style><![CDATA[B > C]]></text-style> D </text></caption>';
    const { project } = importFcpxml(document(first.replace("/>", `>${caption}</asset-clip>`)));
    expect(project.timelines[0].tracks.find((t) => t.kind === "subtitle").free_cues[0].text).toBe(" A & B > C D ");
  });
  it("rejects malformed XML and unsupported versions", () => {
    expect(() => importFcpxml(document(first).replace("</spine>", "</project>"))).toThrow();
    expect(() => importFcpxml(document(first, "1.14"))).toThrow(/1.11/);
  });
  it("does not choose between identical source intervals", () => {
    const baseProject = importFcpxml(document(first + first.replace('offset="1s"', 'offset="8s"'))).project;
    const { lossReport } = importFcpxml(document(first), { baseProject });
    expect(lossReport.items.some((i) => i.consequence.includes("匹配冲突"))).toBe(true);
  });
});
