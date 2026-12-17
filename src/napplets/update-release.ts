import type {VerifiedNappletManifest} from './verified-artifact.ts';

type Publication = Pick<VerifiedNappletManifest, 'tags' | 'content' | 'created_at'>;
export type ReleaseDetails = Readonly<{publishedAt: number; version?: string; notes?: string}>;

// Display hints only. Publication ordering, signature checks and approval use the original event.
function versionLabel(value: string) {
  const text = value.trim();
  if (text.length > 64) return;
  return /^v?(\d+\.\d+\.\d+(?:-[\da-z.-]+)?(?:\+[\da-z.-]+)?)$/i.exec(text)?.[1];
}

function signedVersion({tags, content}: Publication) {
  const declarations = tags.filter(tag => tag[0] === 'version');
  if (declarations.length) return declarations.length === 1 ? versionLabel(declarations[0]?.[1] ?? '') : undefined;
  const labels = content.split('\n').map(line => /(?:^|[.!?][ \t]+)version[: \t]+(\S+?)[.]?$/i.exec(line.trim())).filter(Boolean);
  return labels.length === 1 ? versionLabel(labels[0]?.[1] ?? '') : undefined;
}

function releaseNotes({tags, content}: Publication) {
  const declarations = tags.filter(tag => ['release-notes', 'release_notes', 'changelog'].includes(tag[0] ?? ''));
  if (declarations.length > 1) return;
  const text = declarations.length ? declarations[0]?.[1] : /^(?:what['’]s new|release notes|changelog)[ \t]*:[ \t]*([\s\S]+)/im.exec(content)?.[1];
  const clean = text?.replace(/[\p{Cf}\p{Cc}]/gu, char => char === '\n' ? char : ' ')
    .replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
  if (!clean) return;
  const chars = Array.from(clean);
  return chars.length > 1200 ? chars.slice(0,1200).join('') + '…' : clean;
}

export function releaseDetails(manifest: Publication): ReleaseDetails {
  const version = signedVersion(manifest);
  const notes = releaseNotes(manifest);
  return Object.freeze({publishedAt: manifest.created_at, ...(version && {version}), ...(notes && {notes})});
}
