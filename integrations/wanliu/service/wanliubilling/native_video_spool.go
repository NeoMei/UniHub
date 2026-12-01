package unihub

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/url"
	"os"
	"path/filepath"
	"sync"
	"syscall"
	"time"

	_ "github.com/glebarez/go-sqlite"
)

// The private, local SQLite spool is the submit outbox and ownership index.
// FULL sync makes the dispatch barrier durable before an irreversible POST.
// One bridge owns the spool. Separate processes must not race an in-flight POST.
type NativeVideo struct {
	client *Client
	db     *sql.DB
	lock   *os.File
	ctx    context.Context
	cancel context.CancelFunc
	wg     sync.WaitGroup
	lanes  [64]sync.Mutex
	wake   chan struct{}
}

type videoJob struct {
	ID              string
	Owner           string
	Digest          string
	LedgerRequest   string
	Hold            string
	NativeID        string
	NativeRequestID string
	Submit          *videoSubmitEvidence
	Proof           string
	Meter           routeMeter
	Currency        string
	UnitPrice       string
	MaxQuota        int64
	Phase           string
	Status          string
	SettledUnits    string
	Terminal        string
	Row             int64
	NativeUser      int64
	Body            json.RawMessage `json:",omitempty"`
	Quota           int64
	Created         int64
	Finished        int64

	Deadline         time.Time // ledger reconciliation deadline for protected holds
	SubmitHTTPStatus int
	TimeoutReason    string
}

// StartNativeVideo starts recovery immediately. The parent owns ctx and Close.
func StartNativeVideo(ctx context.Context, client *Client, spoolDir string) (*NativeVideo, error) {
	if client == nil || client.cfg.UpstreamSimulator || !client.cfg.Enabled || client.cfg.UpstreamAPIKey == "" ||
		client.cfg.UpstreamBaseURL == "" || !filepath.IsAbs(spoolDir) {
		return nil, errors.New("video requires a native relay and an absolute private spool directory")
	}
	if err := os.MkdirAll(spoolDir, 0700); err != nil {
		return nil, err
	}
	info, err := os.Lstat(spoolDir)
	if err != nil {
		return nil, err
	}
	if !info.IsDir() || info.Mode().Perm()&0077 != 0 || info.Sys().(*syscall.Stat_t).Uid != uint32(os.Geteuid()) {
		return nil, errors.New("video spool must be a private directory owned by the bridge")
	}
	lock, err := os.Open(spoolDir)
	if err != nil {
		return nil, err
	}
	if err = syscall.Flock(int(lock.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		lock.Close()
		return nil, fmt.Errorf("video spool already in use: %w", err)
	}
	path := filepath.Join(spoolDir, "video.sqlite")
	dsn := url.URL{Scheme: "file", Path: path, RawQuery: "_pragma=synchronous(FULL)&_pragma=busy_timeout(5000)"}
	db, err := sql.Open("sqlite", dsn.String())
	if err != nil {
		lock.Close()
		return nil, err
	}
	db.SetMaxOpenConns(1)
	_, err = db.ExecContext(ctx, `
	CREATE TABLE IF NOT EXISTS jobs (id TEXT PRIMARY KEY, task TEXT UNIQUE, due INTEGER, record BLOB NOT NULL);
	CREATE INDEX IF NOT EXISTS jobs_due ON jobs(due) WHERE due IS NOT NULL;
	UPDATE jobs SET due=0 WHERE due IS NULL AND json_extract(record, '$.Phase') IN ('creating','unconfirmed');`)
	if err != nil {
		db.Close()
		lock.Close()
		return nil, err
	}
	workerCtx, cancel := context.WithCancel(ctx)
	v := &NativeVideo{client: client, db: db, lock: lock, ctx: workerCtx, cancel: cancel, wake: make(chan struct{}, 1)}
	// An embedded relay cannot answer its own HTTP probe before it starts
	// listening. Recovery of existing jobs and non-video startup are independent.
	v.wg.Add(2)
	go v.watchReceipts()
	go v.run()
	return v, nil
}

// Close after draining HTTP handlers. Unfinished receipts resume at next start.
func (v *NativeVideo) Close() error {
	v.cancel()
	v.wg.Wait()
	return errors.Join(v.db.Close(), v.lock.Close())
}

func (v *NativeVideo) load(ctx context.Context, id string) (*videoJob, error) {
	var data []byte
	if err := v.db.QueryRowContext(ctx, "SELECT record FROM jobs WHERE id=?", id).Scan(&data); err != nil {
		return nil, err
	}
	var job videoJob
	if err := json.Unmarshal(data, &job); err != nil {
		return nil, err
	}
	if job.ID != id {
		return nil, errors.New("video spool key mismatch")
	}
	return &job, nil
}

func (v *NativeVideo) save(ctx context.Context, j *videoJob, delay time.Duration) error {
	data, err := json.Marshal(j)
	if err != nil {
		return err
	}
	var due any
	if delay >= 0 {
		due = time.Now().Add(delay).UnixMilli()
	}
	var native any
	if j.NativeID != "" {
		native = j.NativeID
	}
	_, err = v.db.ExecContext(ctx, `INSERT INTO jobs(id,task,due,record) VALUES(?,?,?,?)
	ON CONFLICT(id) DO UPDATE SET task=excluded.task,due=excluded.due,record=excluded.record`, j.ID, native, due, data)
	return err
}

func (v *NativeVideo) signal() {
	select {
	case v.wake <- struct{}{}:
	default:
	}
}

func (v *NativeVideo) watchReceipts() {
	defer v.wg.Done()
	retry := time.Second
	for {
		delay := time.Minute
		if err := v.verifyCapability(v.ctx); err != nil {
			delay = max(retry, v.client.receiptDelay())
			retry = min(2*retry, time.Minute)
		} else {
			retry = time.Second
		}
		select {
		case <-v.ctx.Done():
			return
		case <-time.After(delay):
		}
	}
}

func (v *NativeVideo) run() {
	defer v.wg.Done()
	ticker := time.NewTicker(2 * time.Second)
	defer ticker.Stop()
	for {
		if err := v.batch(v.ctx); err != nil && v.ctx.Err() == nil {
			log.Printf("native video spool read failed")
		}
		select {
		case <-v.ctx.Done():
			return
		case <-v.wake:
		case <-ticker.C:
		}
	}
}

func (v *NativeVideo) batch(ctx context.Context) error {
	rows, err := v.db.QueryContext(ctx, "SELECT id FROM jobs WHERE due<=? ORDER BY due LIMIT 32", time.Now().UnixMilli())
	if err != nil {
		return err
	}
	var ids []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			rows.Close()
			return err
		}
		ids = append(ids, id)
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return err
	}
	var group sync.WaitGroup
	permits := make(chan struct{}, 8)
	for _, id := range ids {
		if ctx.Err() != nil {
			break
		}
		permits <- struct{}{}
		group.Add(1)
		go func() {
			defer group.Done()
			defer func() { <-permits }()
			lane := v.lane(id)
			lane.Lock()
			defer lane.Unlock()
			j, err := v.load(ctx, id)
			if err == nil {
				err = v.advance(ctx, j)
			}
			if err != nil && ctx.Err() == nil {
				// Never serialize in-memory state after an ambiguous or failed
				// write. Retry from the last committed transition.
				_, _ = v.db.ExecContext(ctx, "UPDATE jobs SET due=? WHERE id=? AND due IS NOT NULL", time.Now().Add(15*time.Second).UnixMilli(), id)
				log.Printf("native video reconciliation pending job=%s", id)
			}
		}()
	}
	group.Wait()
	if len(ids) == 32 {
		v.signal()
	}
	return nil
}

func (v *NativeVideo) lane(id string) *sync.Mutex {
	h := videoHash("lock", id)
	return &v.lanes[h[0]%64]
}
