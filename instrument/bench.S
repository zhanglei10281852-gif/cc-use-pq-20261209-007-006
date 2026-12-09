/* Cooperative x86-64 bench. Only the supplied probe entry is called. */
.intel_syntax noprefix
.section .rodata
file_maps:      .asciz "/proc/self/maps"
read_mode:      .asciz "r"
map_record:     .asciz "MAP %s"
begin_record:   .asciz "BEGIN %s %d\n"
hit_record:     .asciz "HIT %s %lx\n"
end_record:     .asciz "END %s %d %d\n"
header_record:  .asciz "BENCH 1 %d\n"
done_record:    .asciz "DONE"
symbol_probe:   .asciz "probe_response"
reference_role: .asciz "reference"
probe_role:     .asciz "probe"
mode_mixed:     .asciz "mixed"
mode_cut:       .asciz "interrupted"
mode_reference: .asciz "reference"
mode_swap:      .asciz "swap"
mode_swap_unstable: .asciz "swap-unstable"
mode_swap_cut:  .asciz "swap-interrupted"
warmup_name:    .asciz "warmup"
reload_name:    .asciz "reload"
return_name:    .asciz "return"
baseline_name:  .asciz "baseline"
candidate_name: .asciz "candidate"
return_1_name:  .asciz "return-1"
return_2_name:  .asciz "return-2"
return_3_name:  .asciz "return-3"
return_4_name:  .asciz "return-4"
return_5_name:  .asciz "return-5"
return_6_name:  .asciz "return-6"
return_7_name:  .asciz "return-7"
return_8_name:  .asciz "return-8"
return_9_name:  .asciz "return-9"
return_10_name: .asciz "return-10"
load_error:     .asciz "could not load the bench probe\n"
symbol_error:   .asciz "fixture probe entry missing\n"
cut_error:      .asciz "bench transport stopped before sealing the step\n"

.text
.globl bench_reference
.type bench_reference, @function
bench_reference:
    lea eax, [rdi + rdi * 2]
    ret
.size bench_reference, .-bench_reference

/* Emit full rows from /proc/self/maps. A read error leaves the step unsealed. */
.type print_maps, @function
print_maps:
    push rbp
    mov rbp, rsp
    sub rsp, 48
    mov QWORD PTR [rbp - 16], 0     /* getline storage */
    mov QWORD PTR [rbp - 24], 0     /* getline capacity */
    lea rdi, file_maps[rip]
    lea rsi, read_mode[rip]
    call fopen@PLT
    test rax, rax
    je .maps_failed
    mov [rbp - 8], rax
.maps_next:
    lea rdi, [rbp - 16]
    lea rsi, [rbp - 24]
    mov rdx, [rbp - 8]
    call getline@PLT
    test rax, rax
    js .maps_finished
    mov rsi, [rbp - 16]
    lea rdi, map_record[rip]
    xor eax, eax
    call printf@PLT
    jmp .maps_next
.maps_finished:
    mov rdi, [rbp - 8]
    call ferror@PLT
    mov [rbp - 32], eax
    mov rdi, [rbp - 16]
    call free@PLT
    mov rdi, [rbp - 8]
    call fclose@PLT
    or eax, [rbp - 32]
    sete al
    movzx eax, al
    leave
    ret
.maps_failed:
    xor eax, eax
    leave
    ret
.size print_maps, .-print_maps

/* step(name, input, probe_path, interrupt, disturbance) returns true only after closure.
   The disturbance perturbs only the stimulus delivered to the probe; the gauge
   still evaluates the nominal input, modeling a bench that drifted after a swap. */
.type step, @function
step:
    push rbp
    mov rbp, rsp
    sub rsp, 48
    mov [rbp - 8], rdi              /* step name */
    mov [rbp - 12], esi             /* synthetic input */
    mov [rbp - 16], ecx             /* interrupt flag */
    mov [rbp - 44], r8d             /* fixture disturbance on the probe stimulus */
    mov rdi, rdx
    mov esi, 2                     /* RTLD_NOW | RTLD_LOCAL */
    call dlopen@PLT
    test rax, rax
    je .step_no_library
    mov [rbp - 24], rax
    mov rdi, rax
    lea rsi, symbol_probe[rip]
    call dlsym@PLT
    test rax, rax
    je .step_no_symbol
    mov [rbp - 32], rax

    lea rdi, begin_record[rip]
    mov rsi, [rbp - 8]
    mov edx, [rbp - 12]
    xor eax, eax
    call printf@PLT
    call print_maps
    test eax, eax
    je .step_abort

    mov edi, [rbp - 12]
    call bench_reference
    mov [rbp - 36], eax
    lea rdi, hit_record[rip]
    lea rsi, reference_role[rip]
    lea rdx, bench_reference[rip]
    xor eax, eax
    call printf@PLT

    mov edi, [rbp - 12]
    add edi, [rbp - 44]             /* drift reaches the probe stimulus, not the gauge */
    call QWORD PTR [rbp - 32]
    mov [rbp - 40], eax
    mov measured_last[rip], eax     /* publish the probe reading for the swap loop */
    lea rdi, hit_record[rip]
    lea rsi, probe_role[rip]
    mov rdx, [rbp - 32]
    xor eax, eax
    call printf@PLT
    cmp DWORD PTR [rbp - 16], 0
    jne .step_cut

    lea rdi, end_record[rip]
    mov rsi, [rbp - 8]
    mov edx, [rbp - 36]
    mov ecx, [rbp - 40]
    xor eax, eax
    call printf@PLT
    mov rdi, [rbp - 24]
    call dlclose@PLT
    test eax, eax
    sete al
    movzx eax, al
    leave
    ret
.step_no_library:
    lea rdi, load_error[rip]
    mov rsi, QWORD PTR stderr[rip]
    call fputs@PLT
    jmp .step_failed
.step_no_symbol:
    lea rdi, symbol_error[rip]
    jmp .step_diagnostic
.step_cut:
    lea rdi, cut_error[rip]
.step_diagnostic:
    mov rsi, QWORD PTR stderr[rip]
    call fputs@PLT
.step_abort:
    mov rdi, [rbp - 24]
    call dlclose@PLT
.step_failed:
    xor eax, eax
    leave
    ret
.size step, .-step

.globl main
.type main, @function
main:
    push rbp
    mov rbp, rsp
    sub rsp, 48
    cmp edi, 4
    jne .main_usage
    mov rax, [rsi + 8]
    mov [rbp - 8], rax             /* requested profile */
    mov rax, [rsi + 16]
    mov [rbp - 16], rax            /* original probe */
    mov [rbp - 24], rax            /* probe at reload */
    mov rax, [rsi + 24]
    mov [rbp - 32], rax            /* replacement probe */
    mov DWORD PTR [rbp - 36], 0     /* interrupt at reload */
    mov DWORD PTR [rbp - 40], 0     /* swap procedure: not requested */
    mov rdi, [rbp - 8]
    lea rsi, mode_mixed[rip]
    call strcmp@PLT
    test eax, eax
    jne .try_interrupted
    mov rax, [rbp - 32]
    mov [rbp - 24], rax
    jmp .main_run
.try_interrupted:
    mov rdi, [rbp - 8]
    lea rsi, mode_cut[rip]
    call strcmp@PLT
    test eax, eax
    jne .try_reference
    mov DWORD PTR [rbp - 36], 1
    jmp .main_run
.try_reference:
    mov rdi, [rbp - 8]
    lea rsi, mode_reference[rip]
    call strcmp@PLT
    test eax, eax
    jne .try_swap
    jmp .main_run
.try_swap:
    mov rdi, [rbp - 8]
    lea rsi, mode_swap[rip]
    call strcmp@PLT
    test eax, eax
    jne .try_swap_unstable
    mov DWORD PTR [rbp - 40], 1     /* transient post-swap drift */
    jmp .main_run
.try_swap_unstable:
    mov rdi, [rbp - 8]
    lea rsi, mode_swap_unstable[rip]
    call strcmp@PLT
    test eax, eax
    jne .try_swap_cut
    mov DWORD PTR [rbp - 40], 2     /* persistent post-swap instability */
    jmp .main_run
.try_swap_cut:
    mov rdi, [rbp - 8]
    lea rsi, mode_swap_cut[rip]
    call strcmp@PLT
    test eax, eax
    jne .main_usage
    mov DWORD PTR [rbp - 40], 3     /* cut during the candidate step */
    jmp .main_run
.main_run:
    mov rdi, QWORD PTR stdout[rip]
    xor esi, esi
    mov edx, 1                     /* _IOLBF */
    xor ecx, ecx
    call setvbuf@PLT
    call getpid@PLT
    lea rdi, header_record[rip]
    mov esi, eax
    xor eax, eax
    call printf@PLT
    cmp DWORD PTR [rbp - 40], 0
    jne .swap_procedure

    lea rdi, warmup_name[rip]
    mov esi, 12
    mov rdx, [rbp - 16]
    xor ecx, ecx
    xor r8d, r8d
    call step
    test eax, eax
    je .main_interrupted
    lea rdi, reload_name[rip]
    mov esi, -7
    mov rdx, [rbp - 24]
    mov ecx, [rbp - 36]
    xor r8d, r8d
    call step
    test eax, eax
    je .main_interrupted
    lea rdi, return_name[rip]
    mov esi, 24
    mov rdx, [rbp - 16]
    xor ecx, ecx
    xor r8d, r8d
    call step
    test eax, eax
    je .main_interrupted
    lea rdi, done_record[rip]
    call puts@PLT
    xor eax, eax
    leave
    ret
/* Same-session swap trial on one input: reference baseline, candidate, then
   the reference again. The return phase repeats until two consecutive probe
   readings agree or the trial budget (1 + 1 + 10 = 12 stimuli) is exhausted. */
.swap_procedure:
    lea rdi, baseline_name[rip]
    mov esi, 12
    mov rdx, [rbp - 16]
    xor ecx, ecx
    xor r8d, r8d
    call step
    test eax, eax
    je .main_interrupted
    lea rdi, candidate_name[rip]
    mov esi, 12
    mov rdx, [rbp - 32]
    xor ecx, ecx
    cmp DWORD PTR [rbp - 40], 3
    jne .candidate_ready
    mov ecx, 1
.candidate_ready:
    xor r8d, r8d
    call step
    test eax, eax
    je .main_interrupted
    mov DWORD PTR [rbp - 44], 1     /* return attempt counter */
.return_attempt:
    mov eax, DWORD PTR [rbp - 44]
    cmp DWORD PTR [rbp - 40], 2
    je .disturb_oscillate
    cmp eax, 1                      /* transient drift: 2, 1, then settled */
    je .disturb_two
    cmp eax, 2
    je .disturb_one
    xor r8d, r8d
    jmp .disturb_ready
.disturb_two:
    mov r8d, 2
    jmp .disturb_ready
.disturb_one:
    mov r8d, 1
    jmp .disturb_ready
.disturb_oscillate:
    test al, 1                      /* persistent instability: 2, -1, 2, -1, ... */
    jz .disturb_low
    mov r8d, 2
    jmp .disturb_ready
.disturb_low:
    mov r8d, -1
.disturb_ready:
    mov eax, DWORD PTR [rbp - 44]
    dec eax
    cdqe
    lea rcx, return_names[rip]
    mov rdi, [rcx + rax*8]
    mov esi, 12
    mov rdx, [rbp - 16]
    xor ecx, ecx
    call step
    test eax, eax
    je .main_interrupted
    cmp DWORD PTR [rbp - 44], 1
    je .return_continue
    mov eax, measured_last[rip]
    cmp eax, DWORD PTR [rbp - 48]
    je .procedure_done
.return_continue:
    mov eax, measured_last[rip]
    mov DWORD PTR [rbp - 48], eax
    inc DWORD PTR [rbp - 44]
    cmp DWORD PTR [rbp - 44], 10
    jle .return_attempt
.procedure_done:
    lea rdi, done_record[rip]
    call puts@PLT
    xor eax, eax
    leave
    ret
.main_interrupted:
    mov eax, 70
    leave
    ret
.main_usage:
    mov eax, 64
    leave
    ret
.size main, .-main
.section .data.rel.ro
.align 8
return_names:
    .quad return_1_name
    .quad return_2_name
    .quad return_3_name
    .quad return_4_name
    .quad return_5_name
    .quad return_6_name
    .quad return_7_name
    .quad return_8_name
    .quad return_9_name
    .quad return_10_name
.section .bss
.align 4
measured_last:
    .skip 4
.section .note.GNU-stack,"",@progbits

