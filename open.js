chrome.action.onClicked.addListener(tab => {
  const valid = /^https:\/\/(www\.)?figma\.com\/(design|file)\//.test(tab.url)
  chrome.windows.create({
    type: "popup",
    url: chrome.runtime.getURL("panel.html") + (valid ? "#" + tab.id : ""),
    width: 530,
    height: 720
  })
})
