//go:build linux

// The only program besides the agent in a sandboxed agent's own sandbox. Under the name of
// a shell or a tool it hands the command to the host, which runs it in a second sandbox.
// Under the name "agenticdriver-lock" the host uses it to cover or uncover the agent's
// sign-in file. See docs/native-tools.md, "Sandboxed mode".
package main

import (
	"crypto/rand"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sync"
	"syscall"
	"time"
)

const commands = "/run/agenticdriver/commands"

func main() {
	name := filepath.Base(os.Args[0])
	if name == "agenticdriver-lock" {
		os.Exit(lock(os.Args[1:]))
	}
	code, err := run(name)
	if err != nil {
		fmt.Fprintln(os.Stderr, "agenticdriver: the command could not be run:", err)
	}
	os.Exit(code)
}

// ---- A command. Named pipes, because an agent's own sandbox may forbid sockets. ----

func frame(to io.Writer, kind byte, data []byte) error {
	head := make([]byte, 5, 5+len(data))
	head[0] = kind
	binary.BigEndian.PutUint32(head[1:], uint32(len(data)))
	_, err := to.Write(append(head, data...))
	return err
}

func run(name string) (int, error) {
	id := make([]byte, 16)
	if _, err := rand.Read(id); err != nil {
		return 97, err
	}
	base := filepath.Join(commands, hex.EncodeToString(id))
	for _, end := range []string{".up", ".down"} {
		if err := syscall.Mkfifo(base+end, 0o600); err != nil {
			return 97, err
		}
		defer os.Remove(base + end)
	}
	down, err := os.OpenFile(base+".down", os.O_RDONLY|syscall.O_NONBLOCK, 0)
	if err != nil {
		return 97, err
	}
	requests, err := os.OpenFile(filepath.Join(commands, "requests"), os.O_WRONLY|syscall.O_NONBLOCK, 0)
	if err != nil {
		return 97, err
	}
	if _, err := requests.Write([]byte(hex.EncodeToString(id) + "\n")); err != nil {
		return 97, err
	}
	requests.Close()
	// The host opens "down" first, so once "up" has a reader both ends are ready.
	var up *os.File
	for deadline := time.Now().Add(15 * time.Second); ; time.Sleep(2 * time.Millisecond) {
		if up, err = os.OpenFile(base+".up", os.O_WRONLY|syscall.O_NONBLOCK, 0); err == nil {
			break
		}
		if time.Now().After(deadline) {
			return 97, err
		}
	}
	cwd, _ := os.Getwd()
	request, err := json.Marshal(map[string]any{"name": name, "args": os.Args[1:], "cwd": cwd})
	if err != nil {
		return 97, err
	}
	var writing sync.Mutex
	send := func(kind byte, data []byte) error {
		writing.Lock()
		defer writing.Unlock()
		return frame(up, kind, data)
	}
	if err := send('R', request); err != nil {
		return 97, err
	}
	go func() {
		chunk := make([]byte, 32*1024)
		for {
			n, err := os.Stdin.Read(chunk)
			if n > 0 && send('I', chunk[:n]) != nil {
				return
			}
			if err != nil {
				send('E', nil)
				return
			}
		}
	}()
	head := make([]byte, 5)
	for {
		if _, err := io.ReadFull(down, head); err != nil {
			return 98, fmt.Errorf("the host closed the command")
		}
		size := binary.BigEndian.Uint32(head[1:])
		if size > 1<<20 {
			return 98, fmt.Errorf("invalid answer")
		}
		data := make([]byte, size)
		if _, err := io.ReadFull(down, data); err != nil {
			return 98, err
		}
		switch head[0] {
		case 'O':
			os.Stdout.Write(data)
		case 'F':
			os.Stderr.Write(data)
		case 'X':
			return int(data[0]), nil
		default:
			return 98, fmt.Errorf("invalid answer")
		}
	}
}
