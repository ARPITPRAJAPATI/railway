output "master_instance_id" {
  description = "Instance ID of Railway-Master"
  value       = aws_instance.master.id
}

output "master_public_ip" {
  description = "Public IP of Railway-Master"
  value       = aws_instance.master.public_ip
}

output "worker_instance_id" {
  description = "Instance ID of Railway-Worker"
  value       = aws_instance.worker.id
}

output "worker_public_ip" {
  description = "Public IP of Railway-Worker"
  value       = aws_instance.worker.public_ip
}

output "jenkins_url" {
  description = "Jenkins Master URL"
  value       = "http://${aws_instance.master.public_ip}:8080"
}

output "sonarqube_url" {
  description = "SonarQube URL"
  value       = "http://${aws_instance.master.public_ip}:9000"
}

output "master_ssh_command" {
  description = "SSH command for Railway-Master"
  value       = "ssh -i ~/Downloads/${var.key_name}.pem ubuntu@${aws_instance.master.public_ip}"
}

output "worker_ssh_command" {
  description = "SSH command for Railway-Worker"
  value       = "ssh -i ~/Downloads/${var.key_name}.pem ubuntu@${aws_instance.worker.public_ip}"
}

output "generated_private_key_pem" {
  description = "Auto-generated private key (save to .pem if local public_key_path was not provided)"
  value       = length(tls_private_key.generated) > 0 ? tls_private_key.generated[0].private_key_pem : "Using existing SSH key at ${var.public_key_path}"
  sensitive   = true
}
