const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const mongoose = require('mongoose');
const { syncMonitoringSystemMessage } = require('../src/utils/annualPlanMonitoringReminders');
const Message = require('../src/models/Message');
const Reminder = require('../src/models/Reminder');
const User = require('../src/models/User');
const HealthRecord = require('../src/models/HealthRecord');

test('reading a monitoring occurrence survives refresh until another measurement falls due', {
  skip: !process.env.MONGOD_BINARY, timeout: 120000,
}, async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'monitor-read-'));
  const db = spawn(process.env.MONGOD_BINARY, ['--dbpath', dir, '--port', '0', '--bind_ip', '127.0.0.1'], { windowsHide: true });
  const exited = once(db, 'exit');
  t.after(async () => {
    await mongoose.disconnect();
    db.kill();
    await exited;
    await fs.rm(dir, { recursive: true, force: true });
  });
  let log = '';
  let port;
  for await (const chunk of db.stdout.iterator({ destroyOnReturn: false })) {
    log += chunk;
    port = log.match(/"msg":"Waiting for connections"[^\n]*?"port":(\d+)/)?.[1];
    if (port) break;
  }
  assert.ok(port, 'isolated MongoDB started');
  db.stdout.resume();
  await mongoose.connect(`mongodb://127.0.0.1:${port}/monitor_test`);
  const user = new mongoose.Types.ObjectId();
  await User.collection.insertOne({ _id: user, onboardingCompleted: true, healthMonitoringPreference: 'enabled' });
  const firstDay = new Date('2026-11-24T01:00:00Z');
  const nextDay = new Date('2026-11-25T01:00:00Z');
  const reminder = { user, systemManaged: true, enabled: true, sourceKey: 'service-cycle:weight', title: '记录体重',
    rollingWeekly: true, nextDueDate: firstDay };
  await Reminder.collection.insertOne(reminder);
  const sync = day => syncMonitoringSystemMessage(String(user), day);
  const first = await sync(firstDay);
  assert.equal(first.unread, true);
  await Message.updateOne({ _id: first._id }, { $set: { unread: false, readAt: firstDay } });
  for (const current of [...await Promise.all([sync(firstDay), sync(firstDay)]), await sync(nextDay)]) {
    assert.equal(current.unread, false);
    assert.deepEqual(current.readAt, firstDay);
    assert.deepEqual(current.createdAt, firstDay);
  }
  const notify = day => syncMonitoringSystemMessage(String(user), day, { sendPush: true });
  const delivered = await notify(nextDay);
  assert.equal(String(delivered._id), String(first._id));
  assert.equal(delivered.unread, true);
  assert.deepEqual(delivered.createdAt, nextDay);
  assert.deepEqual(delivered.action.firstCreatedAt, firstDay);
  await Message.updateOne({ _id: first._id }, { $set: { unread: false, readAt: nextDay } });
  const retried = await notify(new Date(+nextDay + 60000));
  assert.equal(retried.unread, false);
  assert.deepEqual(retried.createdAt, nextDay);
  await Reminder.collection.insertOne({ user, enabled: true, systemManaged: true, sourceKey: 'service-cycle:blood_pressure', title: '测量血压' });
  assert.equal((await sync(nextDay)).unread, true);
  await Message.updateOne({ _id: first._id }, { $set: { unread: false, readAt: nextDay } });
  assert.equal((await sync(nextDay)).unread, false);
  const thirdDay = new Date('2026-11-26T01:00:00Z');
  assert.equal((await sync(thirdDay)).unread, true);
  await HealthRecord.collection.insertMany(['weight', 'bloodPressure'].map(type => ({ user, type, recordedAt: thirdDay })));
  const completed = await notify(thirdDay);
  assert.equal(completed.unread, false);
  assert.deepEqual(completed.createdAt, nextDay);
  assert.equal(await Message.countDocuments({ user }), 1);

  const patient = new mongoose.Types.ObjectId();
  const bp = { user: patient, type: 'bloodPressure', category: 'vitals', label: '血压', value: '135/85' };
  const enqueued = [];
  t.mock.method(require('../src/utils/nativePush'), 'enqueueNativePush', async msg => enqueued.push(msg.title));
  await HealthRecord.create({ ...bp, recordedAt: new Date(Date.now() - 2 * 86400000) });
  assert.equal(enqueued.length, 0);
  await HealthRecord.create(bp);
  assert.deepEqual(enqueued, ['血压偏高提醒']);
  await HealthRecord.insertMany([bp, bp]);
  assert.equal(enqueued.length, 1);
  const recent = await HealthRecord.findOne({ user: patient }).sort({ recordedAt: -1, _id: -1 });
  await HealthRecord.findByIdAndUpdate(recent._id, { value: '145/90' }, { new: true });
  assert.deepEqual(enqueued, ['血压偏高提醒', '血压异常提醒']);

  await t.test('dated arrangements use one inbox entry, three delivery jobs and one staff handoff', async () => {
    t.mock.restoreAll();
    const Task = require('../src/models/Task');
    const FollowUp = require('../src/models/FollowUp');
    const manager = new mongoose.Types.ObjectId();
    await User.updateOne({ _id: user }, { assignedHealthManager: manager, tenantId: new mongoose.Types.ObjectId() });
    const ids = new Set();
    t.mock.method(require('../src/utils/nativePush'), 'enqueueNativePush', async (msg, key) => {
      if (key) ids.add(key);
      return Boolean(key);
    });
    const { scan, validDelivery } = require('../src/utils/upcomingArrangementReminders');
    const at = (d, h = 9) => new Date(`2026-12-0${d}T${String(h).padStart(2, '0')}:00:00+08:00`);
    const task = await Task.create({ user, title: '上传报告', type: 'upload', dueDate: '2026-12-01', dueTime: '09:00' });
    const form = await FollowUp.create({ patientId: user, staffId: manager, date: at(1), status: 'planned', theme: '填写问卷' });
    await FollowUp.create({ patientId: user, staffId: manager, date: at(1), status: 'planned', theme: '每天测量', repeatDaily: true });
    await FollowUp.create({ patientId: user, staffId: manager, date: at(1), status: 'planned', clientVisible: false });
    await Task.create({ user, title: '每日服药', dueDate: '2026-12-01', category: 'medication' });
    const find = () => Message.findOne({ dedupeKey: 'upcoming-arrangement:task:' + task._id }).lean();
    await scan(at(1, 8));
    assert.equal(await find(), null);
    await Promise.all([scan(at(1)), scan(at(1))]);
    const first = await find();
    assert.equal(first.action.attempt, 1);
    assert.equal(ids.size, 2);
    await Message.updateOne({ _id: first._id }, { unread: false });
    await FollowUp.updateOne({ _id: form._id }, { customerFormSubmittedAt: at(1) });
    await scan(at(2));
    assert.equal((await find()).unread, false);
    await scan(at(3));
    const second = await find();
    assert.equal(second.action.attempt, 2);
    assert.equal(second.unread, true);
    assert.deepEqual(second.createdAt, at(3));
    assert.equal(await validDelivery(second, [...ids][0]), false);
    await scan(at(5));
    await Promise.all([scan(at(7)), scan(at(7))]);
    assert.equal(ids.size, 4);
    const last = await find();
    assert.equal(String(last._id), String(first._id));
    assert.equal(last.action.open, false);
    const staffTasks = await FollowUp.find({ workflowKey: 'upcoming-arrangement-handoff' });
    assert.equal(staffTasks.length, 1);
    assert.equal(String(staffTasks[0].assignedTo), String(manager));
    assert.equal(staffTasks[0].clientVisible, false);
    task.dueDate = '2026-12-08';
    await task.save();
    await scan(at(8));
    const moved = await find();
    assert.equal(moved.action.attempt, 1);
    task.status = 'cancelled';
    await task.save();
    assert.equal(await validDelivery(moved, [...ids].at(-1)), false);
    await scan(at(9));
    assert.equal((await find()).unread, false);
  });
});
