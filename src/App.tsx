import { ConfigProvider, Layout, Menu, theme } from 'antd'
import {
  AppstoreOutlined,
  MessageOutlined,
  ThunderboltOutlined,
  FileTextOutlined,
  SettingOutlined,
} from '@ant-design/icons'
import { HashRouter, NavLink, Route, Routes, useLocation } from 'react-router-dom'
import Dashboard from './renderer/pages/Dashboard'
import Chats from './renderer/pages/Chats'
import Analysis from './renderer/pages/Analysis'
import Reports from './renderer/pages/Reports'
import Settings from './renderer/pages/Settings'
import WechatExport from './renderer/pages/WechatExport'

const { Sider, Content } = Layout

function Navigation() {
  const location = useLocation()
  const items = [
    { key: '/dashboard', icon: <AppstoreOutlined />, label: <NavLink to="/dashboard">概览</NavLink> },
    { key: '/chats', icon: <MessageOutlined />, label: <NavLink to="/chats">聊天记录</NavLink> },
    { key: '/analysis', icon: <ThunderboltOutlined />, label: <NavLink to="/analysis">AI 分析</NavLink> },
    { key: '/reports', icon: <FileTextOutlined />, label: <NavLink to="/reports">总结报告</NavLink> },
    { key: '/settings', icon: <SettingOutlined />, label: <NavLink to="/settings">设置</NavLink> },
  ]
  return (
    <Sider width={208} theme="light" className="app-sider">
      <div className="brand">
        <div className="brand-mark">M</div>
        <div>
          <strong>MemoFlow</strong>
          <span>本地聊天记忆</span>
        </div>
      </div>
      <Menu
        mode="inline"
        selectedKeys={[location.pathname]}
        items={items}
        className="app-menu"
      />
    </Sider>
  )
}

function AppShell() {
  return (
    <Layout className="app-layout">
      <Navigation />
      <Content className="app-content">
        <Routes>
          <Route path="/" element={<Dashboard />} />
          <Route path="/dashboard" element={<Dashboard />} />
          <Route path="/chats" element={<Chats />} />
          <Route path="/analysis" element={<Analysis />} />
          <Route path="/reports" element={<Reports />} />
          <Route path="/settings" element={<Settings />} />
          <Route path="/wechat-export" element={<WechatExport />} />
        </Routes>
      </Content>
    </Layout>
  )
}

export default function App() {
  return (
    <ConfigProvider theme={{
      algorithm: theme.defaultAlgorithm,
      token: { colorPrimary: '#5b67d8', borderRadius: 10, fontFamily: 'Inter, Microsoft YaHei, sans-serif' },
    }}>
      <HashRouter>
        <AppShell />
      </HashRouter>
    </ConfigProvider>
  )
}
