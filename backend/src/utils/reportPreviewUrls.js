const jwt = require('jsonwebtoken');
const { urlToKey } = require('./oss');

module.exports = function reportPreviewUrls(report) {
  const urls = report.fileUrls?.length ? report.fileUrls : (report.fileUrl ? [report.fileUrl] : []);
  const keys = report.ossKeys?.length ? report.ossKeys : [report.ossKey];
  return urls.map((url, index) => {
    if (!(keys[index] || urlToKey(url)) || !report._id || !process.env.JWT_SECRET) return '';
    const token = jwt.sign({ scope: 'report-preview', reportId: String(report._id), fileIndex: index },
      process.env.JWT_SECRET, { expiresIn: '30m' });
    return `/api/staff/medical-reports/${report._id}/preview/${index}?token=${encodeURIComponent(token)}`;
  });
};
