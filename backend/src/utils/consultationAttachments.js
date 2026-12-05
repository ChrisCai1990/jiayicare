const mongoose = require('mongoose');
const schema = new mongoose.Schema({ key: String, name: String }, { _id: false });
const filename = /^[a-f0-9-]{36}\.(pdf|png|jpg|jpeg|webp|gif)$/;
function validAttachments(files, caseId) {
  return Array.isArray(files) && files.length <= 10 && files.every(file => {
    if (!caseId || typeof file?.key !== 'string' || typeof file.name !== 'string' || !file.name.trim() || file.name.length > 200) return false;
    const [dir, owner, name, ...rest] = file.key.split('/');
    return dir === 'consultations' && owner === String(caseId) && !rest.length && filename.test(name || '');
  }) && new Set(files.map(f => f.key)).size === files.length;
}

function fileType(buffer) {
  if (buffer.subarray(0, 5).toString() === '%PDF-') return 'application/pdf';
  if (buffer.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return 'image/png';
  if (buffer.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex'))) return 'image/jpeg';
  if (['GIF87a', 'GIF89a'].includes(buffer.subarray(0, 6).toString())) return 'image/gif';
  if (buffer.subarray(0, 4).toString() === 'RIFF' && buffer.subarray(8, 12).toString() === 'WEBP') return 'image/webp';
  return '';
}
module.exports = { schema, validAttachments, fileType, filename };
