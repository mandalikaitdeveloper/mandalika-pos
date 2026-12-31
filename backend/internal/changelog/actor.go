package changelog

import "context"

type actorKey struct{}

// WithActor returns ctx carrying the signed-in user's id, the person a change is logged under.
func WithActor(ctx context.Context, userID string) context.Context {
	return context.WithValue(ctx, actorKey{}, userID)
}

// ActorFrom returns the id set by WithActor, or "" when no person acts.
func ActorFrom(ctx context.Context) string {
	id, _ := ctx.Value(actorKey{}).(string)
	return id
}
