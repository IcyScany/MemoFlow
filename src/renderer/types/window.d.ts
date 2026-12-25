import type { MemoFlowApi } from '../../preload/index'

declare global {
  interface Window {
    memoFlow: MemoFlowApi
  }
}

export {}
