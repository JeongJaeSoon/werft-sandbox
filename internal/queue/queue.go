// Package queue holds messages waiting to be sent.
package queue

type Message struct {
	To      string
	Subject string
	Body    string
}

type Queue struct {
	items chan Message
}

func New(size int) *Queue {
	return &Queue{items: make(chan Message, size)}
}

func (q *Queue) Push(m Message) { q.items <- m }

func (q *Queue) Items() <-chan Message { return q.items }

func (q *Queue) Close() { close(q.items) }
