//go:build linux

package main

import (
	"fmt"
	"os"
	"strconv"
	"syscall"
	"unsafe"
)

const (
	getUserNamespace = 0xb701 // NS_GET_USERNS
	setns            = 308    // x86-64
	umountDetach     = 2
)

// lock covers a file with an unreadable one, or uncovers it, inside one running sandbox. The
// file is never opened. Usage: on|same|off PID COVER INSIDE FILE, where COVER is the
// unreadable file outside the sandbox and INSIDE the same file inside it. "on" also gives
// the cover the file's times, which an agent may compare to learn whether to read it again.
func lock(args []string) int {
	if len(args) != 5 {
		return 2
	}
	switch args[0] {
	case "on":
		var file syscall.Stat_t
		err := syscall.Stat(args[4], &file)
		if err == nil {
			err = syscall.UtimesNano(args[2], []syscall.Timespec{file.Atim, file.Mtim})
		}
		if err != nil {
			fmt.Fprintln(os.Stderr, "times:", err)
			return 1
		}
	case "same", "off":
	default:
		return 2
	}
	pid, err := strconv.Atoi(args[1])
	if err != nil {
		return 2
	}
	mounts, err := syscall.Open(fmt.Sprintf("/proc/%d/ns/mnt", pid), syscall.O_RDONLY|syscall.O_CLOEXEC, 0)
	if err != nil {
		fmt.Fprintln(os.Stderr, "namespace:", err)
		return 1
	}
	owner, _, errno := syscall.RawSyscall(syscall.SYS_IOCTL, uintptr(mounts), getUserNamespace, 0)
	if errno != 0 {
		fmt.Fprintln(os.Stderr, "owner:", errno)
		return 1
	}
	inside, err := syscall.BytePtrFromString(args[3])
	if err != nil {
		return 2
	}
	path, err := syscall.BytePtrFromString(args[4])
	if err != nil {
		return 2
	}
	// Only a process with one thread may join a user namespace, and Go has several.
	child := enter(owner, uintptr(mounts), args[0] != "off", inside, path)
	if child < 0 {
		return 1
	}
	var status syscall.WaitStatus
	for {
		if _, err := syscall.Wait4(child, &status, 0, nil); err != syscall.EINTR {
			break
		}
	}
	if !status.Exited() || status.ExitStatus() != 0 {
		fmt.Fprintln(os.Stderr, "mount:", syscall.Errno(status.ExitStatus()))
		return 1
	}
	return 0
}

// enter forks. The child makes raw system calls only: no allocation, no scheduler.
//
//go:noinline
//go:norace
func enter(owner, mounts uintptr, on bool, inside, path *byte) int {
	var cover, file syscall.Stat_t
	pid, _, errno := syscall.RawSyscall6(syscall.SYS_CLONE, uintptr(syscall.SIGCHLD), 0, 0, 0, 0, 0)
	if errno != 0 {
		return -1
	}
	if pid != 0 {
		return int(pid)
	}
	if _, _, errno = syscall.RawSyscall(setns, owner, syscall.CLONE_NEWUSER, 0); errno != 0 {
		goto failed
	}
	if _, _, errno = syscall.RawSyscall(setns, mounts, syscall.CLONE_NEWNS, 0); errno != 0 {
		goto failed
	}
	if _, _, errno = syscall.RawSyscall(syscall.SYS_STAT, uintptr(unsafe.Pointer(inside)), uintptr(unsafe.Pointer(&cover)), 0); errno != 0 {
		goto failed
	}
	for {
		if _, _, errno = syscall.RawSyscall(syscall.SYS_STAT, uintptr(unsafe.Pointer(path)), uintptr(unsafe.Pointer(&file)), 0); errno != 0 {
			goto failed
		}
		covered := file.Ino == cover.Ino && file.Dev == cover.Dev
		if covered == on {
			break
		}
		if on {
			_, _, errno = syscall.RawSyscall6(syscall.SYS_MOUNT, uintptr(unsafe.Pointer(inside)), uintptr(unsafe.Pointer(path)), 0, syscall.MS_BIND, 0, 0)
		} else {
			_, _, errno = syscall.RawSyscall(syscall.SYS_UMOUNT2, uintptr(unsafe.Pointer(path)), umountDetach, 0)
		}
		if errno != 0 {
			goto failed
		}
	}
	syscall.RawSyscall(syscall.SYS_EXIT_GROUP, 0, 0, 0)
failed:
	syscall.RawSyscall(syscall.SYS_EXIT_GROUP, uintptr(errno), 0, 0)
	return -1
}
