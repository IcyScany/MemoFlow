import { app, dialog, shell } from 'electron'
import path from 'node:path'
import fs from 'node:fs'

export class StorageService {
  readonly projectRoot: string
  readonly configDirectory: string
  readonly configPath: string
  storageDirectory: string

  constructor() {
    this.projectRoot = app.isPackaged
      ? path.dirname(process.execPath)
      : process.cwd()
    this.configDirectory = path.join(this.projectRoot, '.memoflow')
    this.configPath = path.join(this.configDirectory, 'settings.json')
    fs.mkdirSync(this.configDirectory, { recursive: true })

    if (!fs.existsSync(this.configPath)) {
      const legacyConfigPath = path.join(app.getPath('userData'), 'settings.json')
      if (fs.existsSync(legacyConfigPath)) {
        fs.copyFileSync(legacyConfigPath, this.configPath)
      }
    }

    const settings = this.getSettings()
    const configuredDirectory = settings.storageFolder
    this.storageDirectory = configuredDirectory
      ? path.resolve(configuredDirectory)
      : path.join(this.projectRoot, 'data')

    const defaultDirectory = path.join(this.projectRoot, 'data')
    if (configuredDirectory && path.resolve(configuredDirectory) !== defaultDirectory) {
      const sourceDatabase = path.join(defaultDirectory, 'memoflow.sqlite')
      const targetDatabase = path.join(this.storageDirectory, 'memoflow.sqlite')
      if (fs.existsSync(sourceDatabase) && !fs.existsSync(targetDatabase)) {
        fs.mkdirSync(this.storageDirectory, { recursive: true })
        fs.cpSync(defaultDirectory, this.storageDirectory, { recursive: true, force: false })
      }
    }
  }

  init() {
    fs.mkdirSync(this.storageDirectory, { recursive: true })
    fs.mkdirSync(path.join(this.storageDirectory, 'imports'), { recursive: true })
    fs.mkdirSync(path.join(this.storageDirectory, 'analysis'), { recursive: true })
    fs.mkdirSync(path.join(this.storageDirectory, 'logs'), { recursive: true })
  }

  getSettings(): Record<string, string> {
    try {
      return JSON.parse(fs.readFileSync(this.configPath, 'utf8')) as Record<string, string>
    } catch {
      return {}
    }
  }

  saveSettings(settings: Record<string, string>) {
    fs.mkdirSync(this.configDirectory, { recursive: true })
    fs.writeFileSync(this.configPath, JSON.stringify(settings, null, 2), 'utf8')
  }

  setStorageDirectory(directory: string) {
    const previousDirectory = this.storageDirectory
    this.storageDirectory = path.resolve(directory)
    if (previousDirectory !== this.storageDirectory && fs.existsSync(previousDirectory)) {
      fs.mkdirSync(this.storageDirectory, { recursive: true })
      fs.cpSync(previousDirectory, this.storageDirectory, { recursive: true, force: false })
    }
    this.init()
  }

  getDatabasePath() {
    return path.join(this.storageDirectory, 'memoflow.sqlite')
  }

  getLogPath() {
    return path.join(this.storageDirectory, 'logs', 'memoflow.log')
  }

  appendLog(level: 'INFO' | 'WARN' | 'ERROR', message: string, data?: unknown) {
    const suffix = data === undefined
      ? ''
      : ` ${JSON.stringify(data)}`
    fs.appendFileSync(
      this.getLogPath(),
      `[${new Date().toISOString()}] [${level}] ${message}${suffix}\n`,
      'utf8',
    )
  }

  appendTaskLog(
    taskId: number,
    stage: string,
    level: 'INFO' | 'WARN' | 'ERROR',
    event: string,
    data?: unknown,
  ) {
    const directory = path.join(this.storageDirectory, 'analysis', `task-${taskId}`)
    fs.mkdirSync(directory, { recursive: true })
    const suffix = data === undefined ? '' : ` ${JSON.stringify(data)}`
    fs.appendFileSync(
      path.join(directory, 'task.log'),
      `[${new Date().toISOString()}] [${level}] [${stage}] [${event}]${suffix}\n`,
      'utf8',
    )
  }

  appendTaskLogRecord(
    taskId: number,
    stage: string,
    level: 'INFO' | 'WARN' | 'ERROR',
    event: string,
    data: unknown,
  ) {
    const directory = path.join(this.storageDirectory, 'analysis', `task-${taskId}`)
    fs.mkdirSync(directory, { recursive: true })
    const record = [
      `[${new Date().toISOString()}] [${level}] [${stage}] [${event}]`,
      typeof data === 'string' ? data : JSON.stringify(data, null, 2),
      '',
    ].join('\n')
    fs.appendFileSync(path.join(directory, 'task.log'), record, 'utf8')
  }

  copyImportedFile(sourcePath: string, originalName: string) {
    const importsDirectory = path.join(this.storageDirectory, 'imports')
    fs.mkdirSync(importsDirectory, { recursive: true })
    const parsed = path.parse(originalName)
    const stamp = new Date().toISOString().replace(/[:.]/g, '-')
    const destination = path.join(importsDirectory, `${parsed.name}-${stamp}${parsed.ext}`)
    fs.copyFileSync(sourcePath, destination)
    return destination
  }

  writeAnalysisArtifact(taskId: number, fileName: string, content: string) {
    const directory = path.join(this.storageDirectory, 'analysis', `task-${taskId}`)
    fs.mkdirSync(directory, { recursive: true })
    const destination = path.join(directory, fileName)
    fs.writeFileSync(destination, content, 'utf8')
    return destination
  }

  async chooseDirectory(): Promise<string | undefined> {
    const result = await dialog.showOpenDialog({
      title: '选择 MemoFlow 内容保存文件夹',
      defaultPath: this.storageDirectory,
      properties: ['openDirectory', 'createDirectory'],
    })
    if (result.canceled || result.filePaths.length === 0) return undefined
    return result.filePaths[0]
  }

  async openStorageDirectory() {
    await shell.openPath(this.storageDirectory)
  }
}
