import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { MantineProvider, createTheme } from '@mantine/core'
import 'dayjs/locale/zh-cn'
import './index.css'
import App from './App.tsx'

const theme = createTheme({
  primaryColor: 'green',
  fontFamily: "'DM Sans', 'Microsoft YaHei', sans-serif",
  headings: { fontFamily: "'DM Sans', 'Microsoft YaHei', sans-serif" },
  defaultRadius: 'md',
})

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <MantineProvider theme={theme} forceColorScheme="light">
      <App />
    </MantineProvider>
  </StrictMode>,
)
