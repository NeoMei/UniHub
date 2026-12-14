import { randomUUID } from 'node:crypto';
import { isUuid, transaction } from './database.js';

const missingGroup = { error: 'group_not_found' };

async function readDirectory(db, accountId, userId, canManage, { includeMemberRole = false } = {}) {
  if (!canManage) {
    const { rows: groups } = await db.query(`
      WITH RECURSIVE visible(id, parent_id) AS (
        SELECT g.id, g.parent_id FROM enterprise_group_members m
        JOIN enterprise_groups g ON (g.account_id, g.id) = (m.account_id, m.group_id)
        WHERE m.account_id = $1 AND m.user_id = $2
        UNION
        SELECT p.id, p.parent_id FROM visible v JOIN enterprise_groups p ON p.account_id=$1 AND p.id=v.parent_id
      )
      SELECT g.id, g.name, g.parent_id AS "parentId", m.user_id IS NOT NULL AS joined
      FROM visible v JOIN enterprise_groups g ON g.account_id=$1 AND g.id=v.id
      LEFT JOIN enterprise_group_members m ON m.account_id=g.account_id AND m.group_id=g.id AND m.user_id=$2
      ORDER BY g.name, g.id`, [accountId, userId]);
    return { groups, canManage };
  }
  const { rows: groups } = await db.query(`
    SELECT g.id, g.name, g.parent_id AS "parentId",
      ARRAY(SELECT m.user_id FROM enterprise_group_members m
            WHERE m.account_id = g.account_id AND m.group_id = g.id ORDER BY m.user_id) AS "memberIds"
    FROM enterprise_groups g WHERE g.account_id = $1 ORDER BY g.name, g.id`, [accountId]);
  const memberCols = includeMemberRole ? 'u.id, u.name, m.role' : 'u.id, u.name';
  const { rows: members } = await db.query(`
    SELECT ${memberCols} FROM enterprise_members m JOIN users u ON u.id = m.user_id
    WHERE m.account_id = $1 ORDER BY u.name, u.id`, [accountId]);
  return { groups, members, canManage };
}

function groupDetails(body) {
  const name = typeof body?.name === 'string' ? body.name.trim() : '';
  if (!name || name.length > 120 || name.includes('\0')) return null;
  if (body.parentId != null && !isUuid(body.parentId)) return null;
  return { name, parentId: body.parentId };
}

// Writers hold the enterprise account lock for both validation and update.
async function checkParent(db, accountId, parentId, groupId) {
  if (!parentId) return null;
  const { rows: [check] } = await db.query(`
    WITH RECURSIVE ancestors(id, parent_id) AS (
      SELECT id, parent_id FROM enterprise_groups WHERE account_id=$1 AND id=$2
      UNION
      SELECT g.id, g.parent_id FROM ancestors a JOIN enterprise_groups g ON g.account_id=$1 AND g.id=a.parent_id
    )
    SELECT count(*) > 0 AS present, bool_or(id=$3::uuid) AS cycle FROM ancestors`, [accountId, parentId, groupId]);
  if (!check.present) return [404, { error: 'parent_group_not_found' }];
  if (check.cycle) return [409, { error: 'group_cycle' }];
  return null;
}

export function registerEnterpriseGroups(app, pool, auth, write, isPlatformOperator) {
  for (const [prefix, operator] of [['/api/accounts', false], ['/api/admin/enterprises', true]]) {
    const root = prefix + '/:accountId/groups';
    const groupPath = root + '/:groupId';
    const memberPath = groupPath + '/members/:userId';

    function scoped(handler) {
      return async (request, reply) => {
        reply.header('cache-control', 'private, no-store');
        if (operator && !isPlatformOperator(request.auth)) return reply.code(403).send({ error: 'operator_required' });
        const { accountId, groupId, userId } = request.params;
        if (![accountId, groupId, userId].filter(id => id !== undefined).every(isUuid)) {
          return reply.code(400).send({ error: 'invalid_identifier' });
        }
        const read = request.method === 'GET' || request.method === 'HEAD';
        try {
          const result = await transaction(pool, async db => {
            // Use the same account lock as enterprise membership edits. Read the role
            // after acquiring it so a queued write observes any preceding revocation.
            const account = await db.query(`SELECT id FROM accounts WHERE id = $1 AND kind = 'enterprise'
              ${read ? 'FOR SHARE' : 'FOR UPDATE'}`, [accountId]);
            if (!account.rowCount) return [operator ? 404 : 403, { error: 'enterprise_unavailable' }];
            let canManage = operator;
            if (!operator) {
              const { rows: [actor] } = await db.query(`SELECT role FROM enterprise_members
                WHERE account_id = $1 AND user_id = $2 FOR SHARE`, [accountId, request.auth.userId]);
              if (!actor) return [403, { error: 'account_forbidden' }];
              canManage = ['owner', 'admin'].includes(actor.role);
              if (!read && !canManage) return [403, { error: 'account_forbidden' }];
            }
            return handler(db, request, canManage);
          });
          return reply.code(result[0]).send(result[1]);
        } catch (err) {
          if (err.code === '23505' && ['enterprise_group_root_name', 'enterprise_group_child_name'].includes(err.constraint)) {
            return reply.code(409).send({ error: 'group_name_taken' });
          }
          throw err;
        }
      };
    }

    app.get(root, auth, scoped(async (db, req, canManage) =>
      [200, await readDirectory(db, req.params.accountId, req.auth.userId, canManage)]));

    app.post(root, write, scoped(async (db, req) => {
      const details = groupDetails(req.body);
      if (!details) return [400, { error: 'invalid_group_details' }];
      const { accountId } = req.params;
      const parentId = details.parentId ?? null;
      const invalidParent = await checkParent(db, accountId, parentId, null);
      if (invalidParent) return invalidParent;
      const id = randomUUID();
      await db.query('INSERT INTO enterprise_groups (account_id,id,name,parent_id) VALUES ($1,$2,$3,$4)',
        [accountId, id, details.name, parentId]);
      return [201, { id, ...details, parentId }];
    }));

    app.put(groupPath, write, scoped(async (db, req) => {
      const details = groupDetails(req.body);
      if (!details) return [400, { error: 'invalid_group_details' }];
      const { accountId, groupId } = req.params;
      const { rows: [group] } = await db.query('SELECT parent_id FROM enterprise_groups WHERE account_id=$1 AND id=$2',
        [accountId, groupId]);
      if (!group) return [404, missingGroup];
      const parentId = details.parentId === undefined ? group.parent_id : details.parentId;
      if (parentId !== group.parent_id) {
        const invalidParent = await checkParent(db, accountId, parentId, groupId);
        if (invalidParent) return invalidParent;
      }
      await db.query('UPDATE enterprise_groups SET name=$3, parent_id=$4 WHERE account_id=$1 AND id=$2',
        [accountId, groupId, details.name, parentId]);
      return [204];
    }));

    app.delete(groupPath, write, scoped(async (db, req) => {
      const { accountId, groupId } = req.params;
      const children = await db.query('SELECT 1 FROM enterprise_groups WHERE account_id=$1 AND parent_id=$2 LIMIT 1',
        [accountId, groupId]);
      if (children.rowCount) return [409, { error: 'group_has_children' }];
      const { rowCount } = await db.query('DELETE FROM enterprise_groups WHERE account_id=$1 AND id=$2',
        [accountId, groupId]);
      return rowCount ? [204] : [404, missingGroup];
    }));

    app.put(memberPath, write, scoped(async (db, req) => {
      const { accountId, groupId, userId } = req.params;
      const group = await db.query('SELECT 1 FROM enterprise_groups WHERE account_id=$1 AND id=$2', [accountId, groupId]);
      if (!group.rowCount) return [404, missingGroup];
      const member = await db.query('SELECT 1 FROM enterprise_members WHERE account_id=$1 AND user_id=$2', [accountId, userId]);
      if (!member.rowCount) return [404, { error: 'enterprise_member_not_found' }];
      await db.query(`INSERT INTO enterprise_group_members (account_id,group_id,user_id)
        VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, [accountId, groupId, userId]);
      return [204];
    }));

    app.delete(memberPath, write, scoped(async (db, req) => {
      await db.query('DELETE FROM enterprise_group_members WHERE account_id=$1 AND group_id=$2 AND user_id=$3',
        [req.params.accountId, req.params.groupId, req.params.userId]);
      return [204];
    }));
  }
}

export function registerDeviceEnterpriseGroups(app, pool, deviceAuth) {
  app.get('/api/device/enterprise/groups', deviceAuth, async (request, reply) => {
    reply.header('cache-control', 'private, no-store');
    const { accountId, userId } = request.deviceGrant;
    const [status, body] = await transaction(pool, async db => {
      const account = await db.query(
        `SELECT id, name FROM accounts WHERE id = $1 AND kind = 'enterprise' FOR SHARE`,
        [accountId],
      );
      if (!account.rowCount) return [403, { error: 'enterprise_unavailable' }];
      const { rows: [actor] } = await db.query(
        `SELECT role FROM enterprise_members WHERE account_id = $1 AND user_id = $2 FOR SHARE`,
        [accountId, userId],
      );
      if (!actor) return [403, { error: 'account_forbidden' }];
      const canManage = ['owner', 'admin'].includes(actor.role);
      const directory = await readDirectory(db, accountId, userId, canManage, { includeMemberRole: true });
      return [200, {
        accountId,
        accountName: account.rows[0].name ?? '',
        memberRole: actor.role,
        ...directory,
      }];
    });
    return reply.code(status).send(body);
  });
}
