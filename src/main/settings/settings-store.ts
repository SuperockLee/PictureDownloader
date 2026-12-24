import { readFile, rename } from 'node:fs/promises'
import { UISettingsSchema, SettingsPatchSchema, type SettingsPatch, type UISettings } from '../../shared/models'
import { atomicWriteFile } from '../filesystem/atomic-write'

export const DEFAULT_SETTINGS: UISettings = UISettingsSchema.parse({})

export class SettingsStore {
  private cache: UISettings | null = null
  private writeTail: Promise<void> = Promise.resolve()

  constructor(
    private readonly filePath: string,
    private readonly now: () => number = Date.now
  ) {}

  async get(): Promise<UISettings> {
    if (!this.cache) this.cache = await this.read()
    return { ...this.cache, windowBounds: this.cache.windowBounds ? { ...this.cache.windowBounds } : null }
  }

  async update(input: SettingsPatch): Promise<UISettings> {
    const patch = SettingsPatchSchema.parse(input)
    const operation = this.writeTail.then(async () => {
      const current = await this.get()
      const next = UISettingsSchema.parse({
        ...current,
        ...patch,
        windowBounds: patch.windowBounds === undefined ? current.windowBounds : patch.windowBounds
      })
      await atomicWriteFile(this.filePath, `${JSON.stringify(next, null, 2)}\n`)
      this.cache = next
      return await this.get()
    })
    this.writeTail = operation.then(
      () => undefined,
      () => undefined
    )
    return await operation
  }

  private async read(): Promise<UISettings> {
    let text: string
    try {
      text = await readFile(this.filePath, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return UISettingsSchema.parse({})
      return UISettingsSchema.parse({})
    }
    try {
      return UISettingsSchema.parse(JSON.parse(text))
    } catch {
      try {
        await rename(this.filePath, `${this.filePath}.corrupt-${this.now()}.bak`)
      } catch {
        // The defaults remain usable even if the corrupt file cannot be moved.
      }
      return UISettingsSchema.parse({})
    }
  }
}
