package read

import (
	"context"
	"fmt"
	"time"

	"github.com/mandalika/pos-backend/internal/api"
	"github.com/mandalika/pos-backend/internal/changelog"
)

// ChangeLogFilter narrows the Riwayat Perubahan list. Zero values mean "no filter".
type ChangeLogFilter struct {
	From, To *time.Time // From inclusive, To exclusive
	Type, Q  string
}

const changeLogObj = `json_build_object('id',c.id,'occurredAt',c.occurred_at,'source',c.source,'actorId',c.actor_id,
  'actorName',c.actor_name,'entityType',c.entity_type,'action',c.action,'entityId',c.entity_id,
  'entityLabel',c.entity_label,'changeCount',c.change_count,'changes',c.changes)`

// ChangeLog lists the changes newest first. Rows older than changelog.RetentionMonths are never
// returned, also before they are removed.
func (r *Repo) ChangeLog(ctx context.Context, f ChangeLogFilter, page, limit int) ([]api.ChangeLogEntry, int, error) {
	args := []any{changelog.RetentionMonths}
	cond := ` WHERE c.occurred_at >= now() - make_interval(months => $1)`
	add := func(clause string, val any) {
		args = append(args, val)
		cond += " AND " + fmt.Sprintf(clause, len(args))
	}
	if f.Type != "" {
		add("c.entity_type = $%d", f.Type)
	}
	if f.From != nil {
		add("c.occurred_at >= $%d", *f.From)
	}
	if f.To != nil {
		add("c.occurred_at < $%d", *f.To)
	}
	if f.Q != "" {
		add(`(c.actor_name ILIKE $%[1]d ESCAPE '\' OR c.entity_label ILIKE $%[1]d ESCAPE '\')`,
			"%"+likeEscaper.Replace(f.Q)+"%")
	}
	args = append(args, limit, off(page, limit))
	sql := fmt.Sprintf(`WITH t AS (SELECT count(*) AS n FROM change_log c%[1]s),
	     pg AS (SELECT c.id, c.occurred_at FROM change_log c%[1]s
	             ORDER BY c.occurred_at DESC, c.id DESC LIMIT $%[2]d OFFSET $%[3]d)
	SELECT CASE WHEN pg.id IS NULL THEN NULL ELSE %[4]s END, t.n
	  FROM t LEFT JOIN pg ON true
	  LEFT JOIN change_log c ON c.id = pg.id
	 ORDER BY pg.occurred_at DESC, pg.id DESC`,
		cond, len(args)-1, len(args), changeLogObj)
	return pagedCountJSON[api.ChangeLogEntry](ctx, r.Pool, sql, args...)
}
