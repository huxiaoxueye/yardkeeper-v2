const { createState } = require('./utils/state')
const { scanFromQuery } = require('./utils/scan')
App({
  session: createState(),
  onLaunch(options) {
    this.globalData = { launchScan: scanFromQuery(options && options.query) }
  },
  onShow(options) {
    // A platform-generated code should target pages/scan/index. The entry page
    // also accepts a code for local prototype testing; no scanner action writes.
    if (options && options.path === 'pages/entry/index') {
      this.globalData.launchScan = scanFromQuery(options.query)
    }
  },
  globalData: { launchScan: '' }
})
