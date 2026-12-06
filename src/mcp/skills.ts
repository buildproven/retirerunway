// MCP Skills extension (public beta): the server serves the same SKILL.md the
// plugin ships, so a client sees `retire-runway:retire-runway` without
// installing the plugin. One source of truth: the file is read from
// skills/retire-runway/SKILL.md, never copied. Only SKILL.md is served; the
// skill refers to no supporting files.
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import {
  SkillsExtension,
  memorySkillFiles,
} from '@modelcontextprotocol/server/ext/skills'
import type { SkillCatalog } from '@modelcontextprotocol/server/ext/skills'
import type { McpServer } from '@modelcontextprotocol/server'

export const SKILL_NAME = 'retire-runway'

/** Path of the plugin's skill file, relative to the repo root (the cwd of every entry). */
export const SKILL_FILE = 'skills/retire-runway/SKILL.md'

let catalog: Promise<SkillCatalog> | undefined

/** Loads the skill catalog once per process; the file is read as shipped. */
export function loadServedSkills(
  root: string = process.cwd()
): Promise<SkillCatalog> {
  catalog ??= readFile(resolve(root, SKILL_FILE), 'utf8').then(text =>
    SkillsExtension.load(
      memorySkillFiles({ [`${SKILL_NAME}/SKILL.md`]: text }),
      {
        strict: true,
      }
    )
  )
  // A failed load is not cached: the next request tries again.
  catalog.catch(() => {
    catalog = undefined
  })
  return catalog
}

/**
 * Serves the skill on `server`. A missing or invalid skill file must not take
 * the tools down, so a failure is reported through `onError` and skipped.
 */
export async function attachServedSkills(
  server: McpServer,
  onError: (error: unknown) => void = error =>
    console.error('retire-runway: skills not served:', error)
): Promise<void> {
  try {
    ;(await loadServedSkills()).attach(server)
  } catch (error) {
    onError(error)
  }
}
