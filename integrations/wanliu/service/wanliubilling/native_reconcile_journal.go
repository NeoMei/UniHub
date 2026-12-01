package unihub

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/url"
	"os"
	"path/filepath"
	"time"

	_ "github.com/glebarez/go-sqlite" // The native router's pure Go SQLite driver.
)

func openNativeJournal(ctx context.Context, dir string) (*sql.DB, error) {
	if !filepath.IsAbs(dir) {
		return nil, errors.New("native receipt journal requires an absolute state directory")
	}
	if err := os.MkdirAll(dir, 0700); err != nil {
		return nil, err
	}
	// DynamicUser StateDirectory paths can resolve through /var/lib/private.
	info, err := os.Stat(dir)
	if err != nil {
		return nil, err
	}
	if !info.IsDir() || info.Mode().Perm()&0077 != 0 {
		return nil, errors.New("native receipt state directory must be private")
	}
	path := filepath.Join(dir, "native-receipts.sqlite")
	file, err := os.OpenFile(path, os.O_RDWR|os.O_CREATE|os.O_EXCL, 0600)
	switch {
	case err == nil:
		if err := file.Close(); err != nil {
			return nil, err
		}
	case errors.Is(err, os.ErrExist):
		info, err := os.Lstat(path)
		if err != nil {
			return nil, err
		}
		if !info.Mode().IsRegular() || info.Mode().Perm()&0077 != 0 {
			return nil, errors.New("native receipt database must be a private regular file")
		}
	default:
		return nil, err
	}

	// EXTRA also syncs the containing directory after a rollback journal is
	// unlinked. Apply the durability and contention settings on every connection.
	dsn := url.URL{Scheme: "file", Path: path}
	dsn.RawQuery = url.Values{"_pragma": {"busy_timeout(5000)", "synchronous(EXTRA)", "foreign_keys(ON)"}}.Encode()
	db, err := sql.Open("sqlite", dsn.String())
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	_, err = db.ExecContext(ctx, `
		CREATE TABLE IF NOT EXISTS native_receipts (
			hold_id TEXT PRIMARY KEY NOT NULL,
			dispatch BLOB NOT NULL,
			due_ms INTEGER NOT NULL,
			failures INTEGER NOT NULL DEFAULT 0 CHECK (failures >= 0)
		);
		CREATE TABLE IF NOT EXISTS native_verified_debits (
			hold_id TEXT PRIMARY KEY REFERENCES native_receipts(hold_id) ON DELETE CASCADE,
			quota INTEGER NOT NULL CHECK (quota >= 0)
		);
		CREATE INDEX IF NOT EXISTS native_receipts_due ON native_receipts(due_ms, hold_id);`)
	if err != nil {
		db.Close()
		return nil, err
	}
	return db, nil
}

func (r *NativeReconciler) insertDispatch(ctx context.Context, id string, dispatch nativeDispatchRecord, delay time.Duration) error {
	record, err := json.Marshal(dispatch)
	if err != nil {
		return err
	}
	intent := dispatch
	intent.NativeID, intent.Rejected = "", false
	provisional, err := json.Marshal(intent)
	if err != nil {
		return err
	}
	// An identical repeated Track is successful without moving the due time.
	// A changed ID, currency or tariff on the same hold must never overwrite it.
	result, err := r.db.ExecContext(ctx, `
		INSERT INTO native_receipts(hold_id, dispatch, due_ms) VALUES (?, ?, ?)
		ON CONFLICT(hold_id) DO UPDATE SET dispatch = excluded.dispatch,
			due_ms = CASE WHEN dispatch = excluded.dispatch THEN due_ms ELSE excluded.due_ms END
		WHERE dispatch = excluded.dispatch OR dispatch = ?`,
		id, record, time.Now().Add(delay).UnixMilli(), provisional)
	if err != nil {
		return err
	}
	n, err := result.RowsAffected()
	if err == nil && n == 0 {
		return errors.New("conflicting native receipt dispatch for hold")
	}
	return err
}

// Pin the final quota before contacting the ledger. A lost settlement reply
// must remain replayable even after the relay's recent history rolls over.
func (r *NativeReconciler) verifiedQuota(ctx context.Context, id, ref, nativeID string, lookup func() (int64, error)) (int64, error) {
	var quota int64
	err := r.db.QueryRowContext(ctx, `SELECT q.quota FROM native_verified_debits q JOIN native_receipts r USING (hold_id)
		WHERE hold_id = ? AND json_extract(r.dispatch, '$.dispatchRef') = ? AND json_extract(r.dispatch, '$.nativeId') = ?`,
		id, ref, nativeID).Scan(&quota)
	if !errors.Is(err, sql.ErrNoRows) {
		return quota, err
	}
	quota, err = lookup()
	if err != nil {
		return 0, err
	}
	err = r.db.QueryRowContext(ctx, `INSERT INTO native_verified_debits(hold_id, quota)
		SELECT hold_id, ? FROM native_receipts WHERE hold_id = ?
			AND json_extract(dispatch, '$.dispatchRef') = ? AND json_extract(dispatch, '$.nativeId') = ?
		ON CONFLICT(hold_id) DO UPDATE SET quota = excluded.quota WHERE quota = excluded.quota
		RETURNING quota`, quota, id, ref, nativeID).Scan(&quota)
	if errors.Is(err, sql.ErrNoRows) {
		// A peer may already have acknowledged and removed the row while we
		// read the provider. Let the ledger verify that exact duplicate.
		var acknowledged bool
		if err := r.db.QueryRowContext(ctx, "SELECT NOT EXISTS (SELECT 1 FROM native_receipts WHERE hold_id = ?)", id).Scan(&acknowledged); err != nil {
			return 0, err
		}
		if acknowledged {
			return quota, nil
		}
		return 0, errProEvidence
	}
	return quota, err
}
