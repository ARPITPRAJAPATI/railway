pipeline {
    agent { label 'Node' }

    environment {
        SONAR_HOME  = tool 'Sonar'
        DOCKER_USER = 'aruhehe'
        TAG         = "${params.DOCKER_TAG ?: env.BUILD_NUMBER}"
        SERVICES    = 'frontend api-gateway user-service admin-service search-service notification-service booking-service payment-service inventory-service'
    }

    parameters {
        string(name: 'DOCKER_TAG', defaultValue: '', description: 'Optional custom tag. Leave empty to auto-use Jenkins BUILD_NUMBER')
    }

    stages {
        stage('Workspace Cleanup') {
            steps {
                cleanWs()
            }
        }

        stage('Git: Code Checkout') {
            steps {
                git branch: 'main', changelog: false, poll: false, url: 'https://github.com/ARPITPRAJAPATI/railway.git'
            }
        }

        stage('Frontend: Build Verification') {
            steps {
                sh """
                    cd frontend && npm ci && npm run build
                """
            }
        }

        stage('Trivy: Filesystem Scan') {
            steps {
                sh "trivy fs --skip-dirs node_modules --skip-dirs dist --exit-code 0 --severity HIGH,CRITICAL --format table -o trivy-fs-report.html ."
            }
        }

        stage('SonarQube: Code Analysis') {
            steps {
                withSonarQubeEnv('Sonar') {
                    sh """
                        ${SONAR_HOME}/bin/sonar-scanner \
                            -Dsonar.projectName=Railway \
                            -Dsonar.projectKey=Railway \
                            -Dsonar.sources=frontend,api-gateway,user-service,admin-service,search-service,notification-service,booking-service,payment-service,inventory-service,shared \
                            -Dsonar.exclusions=**/node_modules/**,**/dist/**,**/logs/**,**/.git/**
                    """
                }
            }
        }

        stage('SonarQube: Quality Gate') {
            steps {
                timeout(time: 5, unit: 'MINUTES') {
                    waitForQualityGate abortPipeline: false, credentialsId: 'sonar-token'
                }
            }
        }

        stage('OWASP: Dependency-Check') {
            steps {
                withCredentials([string(credentialsId: 'nvd-api-key', variable: 'NVD_API_KEY')]) {
                    dependencyCheck additionalArguments: "--scan ./ --exclude '**/node_modules/**' --exclude '**/dist/**' --disableYarnAudit --disableNodeAudit --format XML --nvdApiKey ${NVD_API_KEY}", odcInstallation: 'OWASP'
                }
                dependencyCheckPublisher pattern: '**/dependency-check-report.xml'
            }
        }

        stage('Docker: Build Images') {
            steps {
                script {
                    for (svc in env.SERVICES.split(' ')) {
                        echo "Building ${DOCKER_USER}/railway-${svc}:${TAG} from repo root..."
                        sh "docker build -f ${svc}/Dockerfile -t ${DOCKER_USER}/railway-${svc}:${TAG} -t ${DOCKER_USER}/railway-${svc}:latest ."
                    }
                }
            }
        }

        stage('Trivy: Container Image Scan') {
            steps {
                script {
                    for (svc in env.SERVICES.split(' ')) {
                        sh "trivy image --exit-code 0 --severity HIGH,CRITICAL --format table -o trivy-${svc}-image.html ${DOCKER_USER}/railway-${svc}:${TAG}"
                    }
                }
            }
        }

        stage('Docker: Push Images') {
            steps {
                script {
                    withDockerRegistry([credentialsId: 'docker', url: '']) {
                        for (svc in env.SERVICES.split(' ')) {
                            sh "docker push ${DOCKER_USER}/railway-${svc}:${TAG}"
                            sh "docker push ${DOCKER_USER}/railway-${svc}:latest"
                        }
                    }
                }
            }
        }

        stage('Trigger: GitOps CD Pipeline') {
            steps {
                script {
                    echo "Triggering GitOps CD Pipeline with Tag: ${TAG}..."
                    build job: 'Railway-CD', parameters: [
                        string(name: 'IMAGE_TAG', value: "${TAG}")
                    ], wait: false
                }
            }
        }
    }

    post {
        always {
            archiveArtifacts artifacts: '*.html, **/dependency-check-report.xml', allowEmptyArchive: true
            echo "CI Pipeline Finished for tag ${TAG}"
        }
        failure {
            echo "CI Pipeline Failed. Please check the logs above."
            emailext (
                attachLog: true,
                to: "arpitprajapati2005@gmail.com",
                subject: "[FAILED] Railway Microservices CI Pipeline - Build #${env.BUILD_NUMBER}",
                mimeType: 'text/html',
                body: """
                    <!DOCTYPE html>
                    <html>
                    <body style="font-family: Arial, sans-serif; background-color: #0f172a; color: #f8fafc; padding: 20px;">
                        <div style="max-width: 600px; margin: auto; background-color: #1e293b; border-radius: 12px; padding: 24px; border: 1px solid #ef4444;">
                            <h2 style="color: #ef4444; margin-top: 0;">CI Pipeline Failed</h2>
                            <p style="color: #94a3b8;">One of the CI stages (Build, Trivy, SonarQube, OWASP, or Docker) has failed.</p>
                            <p><strong>Job:</strong> ${env.JOB_NAME}</p>
                            <p><strong>Build Number:</strong> #${env.BUILD_NUMBER}</p>
                            <div style="margin-top: 20px;">
                                <a href="${env.BUILD_URL}console" style="background-color: #ef4444; color: white; padding: 10px 18px; border-radius: 6px; text-decoration: none; font-weight: bold;">Inspect Failure Logs</a>
                            </div>
                        </div>
                    </body>
                    </html>
                """
            )
        }
    }
}
