import { createApp } from './app.js'

const port = Number(process.env.PORT || 3001)

createApp().listen(port, () => {
  console.log(`Road AI Maintenance Server listening on http://localhost:${port}`)
})
