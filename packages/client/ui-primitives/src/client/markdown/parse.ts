/**
 * The markdown renderer's two mdast grammars, one per rendering arm. Each
 * arm is internally consistent — the incremental tail parses, the one-shot
 * parses, and the plain-text projection of a given grammar always agree on
 * where blocks start and end — and the settled grammar is the streaming one
 * plus the math extensions, so the arms differ only where TeX delimiters
 * begin a math construct (a `$$` block is a paragraph while streaming and a
 * math block once settled, by design).
 */

import type { Root } from 'mdast'
import { recoverLocalImages } from './local-image-syntax.ts'
import { fromMarkdown } from 'mdast-util-from-markdown'
import { gfmFromMarkdown } from 'mdast-util-gfm'
import { mathFromMarkdown } from 'mdast-util-math'
import { gfm } from 'micromark-extension-gfm'
import { math } from 'micromark-extension-math'
import { cjkFriendlyStrong } from './cjkFriendlyStrong.ts'
import { mathCompatibility } from './mathCompatibility.ts'
import { windowsPathDestinations } from './windows-path-destinations.ts'

/** GFM strikethrough requires `~~`; a single `~` stays literal, as in ranges such as `10~20`. */
const gfmOptions = { singleTilde: false }

const MAX_PARSE_CACHE_ENTRIES = 512
const MAX_CACHEABLE_TEXT_LENGTH = 65_536

const gfmCache = new Map<string, Root>()
const gfmWithMathCache = new Map<string, Root>()

function readCached(cache: Map<string, Root>, text: string): Root | undefined {
  const hit = cache.get(text)
  if (hit === undefined) return undefined
  cache.delete(text)
  cache.set(text, hit)
  return hit
}

function writeCached(cache: Map<string, Root>, text: string, root: Root): void {
  if (text.length > MAX_CACHEABLE_TEXT_LENGTH) return
  if (cache.size >= MAX_PARSE_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value
    if (oldest !== undefined) cache.delete(oldest)
  }
  cache.set(text, root)
}

/**
 * Parse GFM markdown (the streaming arm's grammar: no math, so incomplete
 * TeX never flashes KaTeX errors mid-stream).
 * @param text - Markdown source.
 * @returns The mdast root.
 */
export function parseGfm(text: string): Root {
  const cached = readCached(gfmCache, text)
  if (cached !== undefined) return cached
  const root = recoverLocalImages(fromMarkdown(text, {
    extensions: [gfm(gfmOptions), cjkFriendlyStrong()],
    mdastExtensions: [gfmFromMarkdown(), windowsPathDestinations()],
  }), text)
  writeCached(gfmCache, text, root)
  return root
}

/**
 * Parse GFM markdown plus TeX math with the compatibility delimiters
 * (the settled arm's grammar).
 * @param text - Markdown source.
 * @returns The mdast root.
 */
export function parseGfmWithMath(text: string): Root {
  const cached = readCached(gfmWithMathCache, text)
  if (cached !== undefined) return cached
  const root = recoverLocalImages(fromMarkdown(text, {
    extensions: [gfm(gfmOptions), cjkFriendlyStrong(), mathCompatibility(), math()],
    mdastExtensions: [gfmFromMarkdown(), mathFromMarkdown(), windowsPathDestinations()],
  }), text)
  writeCached(gfmWithMathCache, text, root)
  return root
}
