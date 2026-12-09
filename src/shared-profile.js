import sharp from 'sharp';
import { BillingError } from './billing/errors.js';
import { sendBillingError } from './billing/errors.js';
import { transaction } from './database.js';

const MAX_AVATAR_BYTES = 512 * 1024;
const denied = (code, status = 400) => { throw new BillingError(code, status); };

function displayName(value) {
  if (typeof value !== 'string' || value.includes('\0') || [...value.trim()].length > 80) denied('invalid_request');
  return value.trim();
}

async function normalizeAvatarInput(body) {
  if (!['image/png', 'image/jpeg'].includes(body?.contentType) || typeof body.dataBase64 !== 'string') denied('invalid_request');
  const compact = body.dataBase64.replace(/\s/g, '');
  let bytes;
  try { bytes = Buffer.from(compact, 'base64'); } catch { denied('invalid_request'); }
  if (!bytes.length || bytes.length > MAX_AVATAR_BYTES || bytes.toString('base64') !== compact) denied('invalid_request');
  try {
    return await sharp(bytes, { failOn: 'error', limitInputPixels: 4096 * 4096 })
      .rotate().resize({ width: 256, height: 256, fit: 'cover' })
      .toColorspace('srgb').png({ compressionLevel: 9 }).toBuffer();
  } catch { denied('invalid_avatar'); }
}

async function sendUserAvatar(pool, userId, reply) {
  const { rows: [avatar] } = await pool.query('SELECT avatar_bytes AS bytes, avatar_content_type AS type FROM users WHERE id = $1', [userId]);
  if (!avatar?.bytes || !['image/png', 'image/jpeg'].includes(avatar.type)) {
    return reply.code(404).send({ error: 'avatar_not_found' });
  }
  return reply
    .type(avatar.type)
    .header('content-disposition', 'inline')
    .header('cache-control', 'private, no-store')
    .send(avatar.bytes);
}

export async function serializeUserProfile(pool, userId) {
  const { rows: [user] } = await pool.query('SELECT id, name, email, phone, (avatar_bytes IS NOT NULL) AS "avatarAvailable", profile_version AS version FROM users WHERE id = $1', [userId]);
  if (!user) denied('profile_not_found', 404);
  return { ...user, phone: user.phone ?? '', username: '', displayName: user.name, avatarAvailable: Boolean(user.avatarAvailable), version: user.version.toString() };
}

export async function hasProfileSharingGrant(db, userId, appId) {
  const { rows: [grant] } = await db.query('SELECT 1 FROM device_profile_grants WHERE user_id = $1 AND app_id = $2', [userId, appId]);
  return Boolean(grant);
}

export async function requireDeviceProfileWrite(db, grant) {
  await grant.lockForWrite(db);
  if (!grant.profileSharing || !grant.appAuthorized) denied('profile_sharing_required', 403);
  if (!await hasProfileSharingGrant(db, grant.userId, grant.appId)) denied('profile_sharing_required', 403);
}

export function registerSharedProfile(app, pool, auth, write, portalAuth = null) {
  const profileWrite = auth;
  const writeRoute = async (request, reply, operation) => {
    try { return await operation(); }
    catch (error) { return sendBillingError(reply, error); }
  };
  app.get('/api/device/profile', auth, async (request, reply) => writeRoute(request, reply, async () => {
    const grant = request.deviceGrant;
    const [profile, granted] = await Promise.all([
      serializeUserProfile(pool, grant.userId),
      grant.profileSharing && grant.appAuthorized ? hasProfileSharingGrant(pool, grant.userId, grant.appId) : false,
    ]);
    return { ...profile, canEditProfile: Boolean(granted) };
  }));
  app.patch('/api/device/profile', { ...profileWrite, bodyLimit: 4096 }, (request, reply) => writeRoute(request, reply, async () => {
    const grant = request.deviceGrant;
    if (Object.keys(request.body ?? {}).some(key => key !== 'displayName')) denied('invalid_request');
    const name = displayName(request.body?.displayName);
    await transaction(pool, async db => {
      await requireDeviceProfileWrite(db, grant);
      await db.query('UPDATE users SET name = $2, display_name_customized = true, profile_version = profile_version + 1, profile_updated_at = statement_timestamp() WHERE id = $1', [grant.userId, name]);
    });
    return { ...await serializeUserProfile(pool, grant.userId), canEditProfile: true };
  }));
  app.put('/api/device/profile/avatar', { ...profileWrite, bodyLimit: 1024 * 1024 }, (request, reply) => writeRoute(request, reply, async () => {
    const grant = request.deviceGrant;
    const avatar = await normalizeAvatarInput(request.body);
    await transaction(pool, async db => {
      await requireDeviceProfileWrite(db, grant);
      await db.query('UPDATE users SET avatar_bytes = $2, avatar_content_type = $3, profile_version = profile_version + 1, profile_updated_at = statement_timestamp() WHERE id = $1', [grant.userId, avatar, 'image/png']);
    });
    return { ...await serializeUserProfile(pool, grant.userId), canEditProfile: true };
  }));
  app.delete('/api/device/profile/avatar', profileWrite, (request, reply) => writeRoute(request, reply, async () => {
    const grant = request.deviceGrant;
    await transaction(pool, async db => {
      await requireDeviceProfileWrite(db, grant);
      await db.query('UPDATE users SET avatar_bytes = NULL, avatar_content_type = NULL, profile_version = profile_version + 1, profile_updated_at = statement_timestamp() WHERE id = $1', [grant.userId]);
    });
    return { ...await serializeUserProfile(pool, grant.userId), canEditProfile: true };
  }));
  app.get('/api/device/profile/avatar', auth, async (request, reply) => sendUserAvatar(pool, request.deviceGrant.userId, reply));

  if (portalAuth) {
    app.get('/api/me/profile', portalAuth, (request, reply) => writeRoute(request, reply, () => serializeUserProfile(pool, request.auth.userId)));
    app.patch('/api/me/profile', { ...write, bodyLimit: 4096 }, (request, reply) => writeRoute(request, reply, async () => {
      if (Object.keys(request.body ?? {}).some(key => key !== 'displayName')) denied('invalid_request');
      const name = displayName(request.body?.displayName);
      await pool.query(
        'UPDATE users SET name = $2, display_name_customized = true, profile_version = profile_version + 1, profile_updated_at = statement_timestamp() WHERE id = $1',
        [request.auth.userId, name],
      );
      return serializeUserProfile(pool, request.auth.userId);
    }));
    app.get('/api/me/avatar', portalAuth, async (request, reply) => sendUserAvatar(pool, request.auth.userId, reply));
    app.put('/api/me/avatar', { ...write, bodyLimit: 1024 * 1024 }, (request, reply) => writeRoute(request, reply, async () => {
      const avatar = await normalizeAvatarInput(request.body);
      await pool.query(
        'UPDATE users SET avatar_bytes = $2, avatar_content_type = $3, profile_version = profile_version + 1, profile_updated_at = statement_timestamp() WHERE id = $1',
        [request.auth.userId, avatar, 'image/png'],
      );
      return serializeUserProfile(pool, request.auth.userId);
    }));
    app.delete('/api/me/avatar', write, (request, reply) => writeRoute(request, reply, async () => {
      await pool.query(
        'UPDATE users SET avatar_bytes = NULL, avatar_content_type = NULL, profile_version = profile_version + 1, profile_updated_at = statement_timestamp() WHERE id = $1',
        [request.auth.userId],
      );
      return serializeUserProfile(pool, request.auth.userId);
    }));
  }
}
