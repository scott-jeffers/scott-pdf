// Signing with a digital ID (certificate) and checking signatures.
// The crypto code is loaded only when someone needs it.

import type { Engine } from "./engine/client";
import type { WidgetData } from "./engine/protocol";
import { openForm, showField } from "./dialog";
import { download } from "./util";

export interface SigningHost {
  engine: Engine;
  busy<T>(label: string, fn: () => Promise<T>): Promise<T>;
  toast(message: string): void;
  /** Replace the open document with these bytes (keeping its name), then save it. */
  replaceAndSave(bytes: Uint8Array): Promise<void>;
  defaultName(): string;
}

const loadCrypto = () => import("./digitalid");

export async function digitalSign(field: WidgetData, host: SigningHost): Promise<void> {
  let error = "";
  let lastValues: Record<string, unknown> = {};
  for (;;) {
    const v = await openForm({
      title: "Sign with a digital ID",
      description:
        "A digital signature proves who signed and shows if the PDF changes afterwards. Your digital ID stays on this device. " +
        "Anything added to the PDF after signing is saved as a separate update so the signature stays valid.",
      fields: [
        ...(error ? [{ kind: "note" as const, text: error, tone: "warn" as const }] : []),
        { kind: "checkbox", key: "create", label: "I don't have a digital ID. Make one for me.", value: !!lastValues.create },
        { kind: "file", key: "file", label: "Digital ID file (.p12 or .pfx)", accept: ".p12,.pfx,application/x-pkcs12" },
        { kind: "text", key: "name", label: "Your name", value: String(lastValues.name ?? host.defaultName()) },
        { kind: "text", key: "email", label: "Email (optional)", value: String(lastValues.email ?? "") },
        { kind: "text", key: "org", label: "Organization (optional)", value: String(lastValues.org ?? "") },
        { kind: "password", key: "password", label: "Digital ID password", hint: "For a new ID, choose a password to protect the file." },
        { kind: "text", key: "reason", label: "Reason (optional)", value: String(lastValues.reason ?? ""), placeholder: "I approve this document" },
        { kind: "text", key: "location", label: "Location (optional)", value: String(lastValues.location ?? "") },
      ],
      submitLabel: "Sign",
      onChange(values, form) {
        const create = !!values.create;
        showField(form, "file", !create);
        showField(form, "name", create);
        showField(form, "email", create);
        showField(form, "org", create);
      },
      validate(values) {
        if (values.create) {
          if (!String(values.name).trim()) return "Enter your name for the new digital ID.";
          if (String(values.password).length < 6) return "Choose a password of at least 6 characters to protect the new digital ID.";
        } else if (!(values.file as File[]).length) return "Choose your digital ID file, or tick the box to make one.";
        return null;
      },
    });
    if (!v) return;
    lastValues = { ...v, password: "" };
    const crypto = await loadCrypto();
    let id: Awaited<ReturnType<typeof crypto.readDigitalId>>;
    try {
      if (v.create) {
        const made = await host.busy("Making your digital ID…", () =>
          crypto.createDigitalId({ name: String(v.name).trim(), email: String(v.email).trim(), organization: String(v.org).trim(), password: String(v.password), years: 5 }),
        );
        id = made.id;
        download(made.p12, `${id.name.replace(/[^\p{L}\p{N} ._-]/gu, "")} digital ID.p12`, "application/x-pkcs12");
        host.toast("Your new digital ID was downloaded. Keep it and its password safe to sign again later.");
      } else {
        const data = await (v.file as File[])[0].arrayBuffer();
        id = crypto.readDigitalId(data, String(v.password));
      }
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
      continue;
    }
    if (id.notAfter < new Date()) {
      error = `This digital ID expired on ${id.notAfter.toLocaleDateString()}.`;
      continue;
    }

    const date = new Date();
    const lines = [`Digitally signed by ${id.name}`, `Date: ${date.toLocaleString()}`];
    if (v.reason) lines.push(`Reason: ${v.reason}`);
    if (v.location) lines.push(`Location: ${v.location}`);
    try {
      const signed = await host.busy("Signing…", async () => {
        const prepared = await host.engine.call("sign-prepare", {
          page: field.page,
          widgetId: field.id,
          date: date.getTime(),
          name: id.name,
          reason: String(v.reason || "") || undefined,
          location: String(v.location || "") || undefined,
          contactInfo: id.email ?? undefined,
          lines,
        });
        return crypto.signPrepared(new Uint8Array(prepared), id, date);
      });
      await host.replaceAndSave(signed);
    } catch (err) {
      host.toast(`Couldn't sign. ${err instanceof Error ? err.message : String(err)}`);
    }
    return;
  }
}

export async function checkAll(engine: Engine) {
  const list = await engine.call("signatures", {});
  if (!list.length) return [];
  const { checkSignature } = await loadCrypto();
  return Promise.all(list.map(checkSignature));
}

/** After opening: say briefly whether the PDF's signatures hold. */
export async function announceSignatures(engine: Engine, toast: (m: string) => void): Promise<void> {
  const checks = await checkAll(engine);
  if (!checks.length) return;
  const bad = checks.filter((c) => c.status === "invalid").length;
  const unknown = checks.filter((c) => c.status === "unknown").length;
  const n = checks.length;
  const noun = n === 1 ? "digital signature" : "digital signatures";
  if (bad) toast(`⚠ This PDF has ${n} ${noun}, and ${bad === n ? (n === 1 ? "it isn't" : "none are") : `${bad} aren't`} valid. See Pages & file › Signatures.`);
  else if (unknown) toast(`This PDF has ${n} ${noun}. Some couldn't be checked. See Pages & file › Signatures.`);
  else toast(`✓ This PDF has ${n} valid ${noun}${n === 1 ? ` (${checks[0].signer})` : ""}. See Pages & file › Signatures.`);
}

export async function showSignatures(engine: Engine, goTo: (page: number) => void): Promise<void> {
  const checks = await checkAll(engine);
  if (!checks.length) {
    await openForm({
      title: "Signatures",
      description:
        "This PDF has no digital signatures.\n\nTo sign with a digital ID: add a Signature field (Forms, on the left) where you want to sign, then click the field and choose Digital ID.",
      fields: [],
      submitLabel: "OK",
    });
    return;
  }
  const icon = { valid: "✓", invalid: "✗", unknown: "?" } as const;
  const v = await openForm({
    title: "Signatures",
    description: `${checks.length} digital ${checks.length === 1 ? "signature" : "signatures"} in this PDF.`,
    fields: [
      ...checks.map((c) => ({
        kind: "note" as const,
        tone: c.status === "valid" ? ("info" as const) : ("warn" as const),
        text: [
          `${icon[c.status]} ${c.signer}${c.signedAt ? ` · ${c.signedAt.toLocaleString()}` : ""}`,
          c.summary,
          ...(c.info.reason ? [`Reason: ${c.info.reason}`] : []),
          ...(c.info.location ? [`Location: ${c.info.location}`] : []),
          ...c.details,
          `Field “${c.info.field}”${c.info.page >= 0 ? ` on page ${c.info.page + 1}` : ""}.`,
        ].join("\n"),
      })),
      ...(checks.some((c) => c.info.page >= 0)
        ? [{ kind: "select" as const, key: "go", label: "Go to", value: "", options: [["", "Stay here"] as [string, string], ...checks.filter((c) => c.info.page >= 0).map((c) => [String(c.info.page), `${c.signer} (page ${c.info.page + 1})`] as [string, string])] }]
        : []),
    ],
    submitLabel: "Done",
  });
  if (v && v.go !== undefined && v.go !== "") goTo(Number(v.go));
}
