import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline'

interface JsonLineResponse {
  id?: string
  ok: boolean
  event?: string
  data?: Record<string, unknown>
  error?: { type: string; message: string }
}

export class WechatExporterService {
  private process: ChildProcessWithoutNullStreams | null = null
  private readonly pending = new Map<string, {
    resolve: (response: JsonLineResponse) => void
    onProgress?: (progress: { current: number; total: number; message: string }) => void
  }>()
  private requestCounter = 0

  constructor(private readonly projectRoot: string) {}

  start(): void {
    if (this.process && !this.process.killed) return

    const venvPython = path.join(this.projectRoot, 'service', '.venv', 'Scripts', 'python.exe')
    const python = fs.existsSync(venvPython) ? venvPython : 'py'
    const args = fs.existsSync(venvPython)
      ? ['-m', 'wechat_json_exporter']
      : ['-3', '-m', 'wechat_json_exporter']
    this.process = spawn(python, args, {
      cwd: path.join(this.projectRoot, 'service'),
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    })

    const reader = readline.createInterface({ input: this.process.stdout })
    reader.on('line', (line) => {
      try {
        const response = JSON.parse(line) as JsonLineResponse
        if (response.id && this.pending.has(response.id)) {
          const pending = this.pending.get(response.id)!
          if (response.event === 'progress') {
            pending.onProgress?.({
              current: Number(response.data?.current || 0),
              total: Number(response.data?.total || 0),
              message: String(response.data?.message || ''),
            })
          } else {
            this.pending.delete(response.id)
            pending.resolve(response)
          }
        }
      } catch {
        // Ignore non-JSON stdout noise from the local service.
      }
    })

    this.process.stderr.on('data', () => undefined)
    this.process.on('exit', () => {
      this.process = null
      for (const pending of this.pending.values()) {
        pending.resolve({ ok: false, error: { type: 'ServiceStopped', message: '微信导出服务已停止' } })
      }
      this.pending.clear()
    })
  }

  async request(
    command: string,
    fields: Record<string, unknown> = {},
    onProgress?: (progress: { current: number; total: number; message: string }) => void,
  ): Promise<JsonLineResponse> {
    this.start()
    if (!this.process) {
      return { ok: false, error: { type: 'ServiceUnavailable', message: '无法启动微信导出服务' } }
    }

    const id = String(++this.requestCounter)
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error('微信导出服务请求超时'))
      }, 300000)

      this.pending.set(id, {
        resolve: (response) => {
          clearTimeout(timeout)
          resolve(response)
        },
        onProgress,
      })
      this.process!.stdin.write(`${JSON.stringify({ id, command, ...fields })}\n`, 'utf8')
    })
  }

  close(): void {
    if (!this.process) return
    try {
      this.process.stdin.end()
    } catch {
      this.process.kill()
    }
    this.process = null
  }
}
