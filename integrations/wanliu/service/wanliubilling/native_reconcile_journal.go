package unihub

import (
	"context"
	"database/sql"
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
	dsn.RawQuery = url.Values{"_pragma": {"busy_timeout(5000)", "synchronous(EXTRA)"}}.Encode()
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
		CREATE INDEX IF NOT EXISTS native_receipts_due ON native_receipts(due_ms, hold_id);`)
	if err != nil {
		db.Close()
		return nil, err
	}
	return db, nil
}

func (r *NativeReconciler) insertDispatch(ctx context.Context, id string, record []byte) error {
	// An identical repeated Track is successful without moving the due time.
	// A changed ID, currency or tariff on the same hold must never overwrite it.
	result, err := r.db.ExecContext(ctx, `
		INSERT INTO native_receipts(hold_id, dispatch, due_ms) VALUES (?, ?, ?)
		ON CONFLICT(hold_id) DO UPDATE SET hold_id = excluded.hold_id
		WHERE native_receipts.dispatch = excluded.dispatch`,
		id, record, time.Now().Add(nativeReceiptGrace).UnixMilli())
	if err != nil {
		return err
	}
	n, err := result.RowsAffected()
	if err == nil && n == 0 {
		return errors.New("conflicting native receipt dispatch for hold")
	}
	return err
}
